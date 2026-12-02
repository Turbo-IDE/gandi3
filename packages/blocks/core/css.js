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
 * @fileoverview Inject Blockly's CSS synchronously.
 * @author fraser@google.com (Neil Fraser)
 */
'use strict';

/**
 * @name Blockly.Css
 * @namespace
 */
goog.provide('Blockly.Css');

goog.require('Blockly.Colours');

goog.require('goog.userAgent');

/**
 * List of cursors.
 * @enum {string}
 */
Blockly.Css.Cursor = {
  OPEN: 'handopen',
  CLOSED: 'handclosed',
  DELETE: 'handdelete'
};

/**
 * Current cursor (cached value).
 * @type {string}
 * @private
 */
Blockly.Css.currentCursor_ = '';

/**
 * Large stylesheet added by Blockly.Css.inject.
 * @type {Element}
 * @private
 */
Blockly.Css.styleSheet_ = null;

/**
 * Path to media directory, with any trailing slash removed.
 * @type {string}
 * @private
 */
Blockly.Css.mediaPath_ = '';

/**
 * Inject the CSS into the DOM.  This is preferable over using a regular CSS
 * file since:
 * a) It loads synchronously and doesn't force a redraw later.
 * b) It speeds up loading by not blocking on a separate HTTP transfer.
 * c) The CSS content may be made dynamic depending on init options.
 * @param {boolean} hasCss If false, don't inject CSS
 *     (providing CSS becomes the document's responsibility).
 * @param {string} pathToMedia Path from page to the Blockly media directory.
 */
Blockly.Css.inject = function(hasCss, pathToMedia) {
  // Only inject the CSS once.
  if (Blockly.Css.styleSheet_) {
    return;
  }
  // Placeholder for cursor rule.  Must be first rule (index 0).
  var text = '.blocklyDraggable {}\n';
  if (hasCss) {
    text += Blockly.Css.CONTENT.join('\n');
    if (Blockly.FieldDate) {
      text += Blockly.FieldDate.CSS.join('\n');
    }
  }
  // Strip off any trailing slash (either Unix or Windows).
  Blockly.Css.mediaPath_ = pathToMedia.replace(/[\\\/]$/, '');
  text = text.replace(/<<<PATH>>>/g, Blockly.Css.mediaPath_);
  // Dynamically replace colours in the CSS text, in case they have
  // been set at run-time injection.
  for (var colourProperty in Blockly.Colours) {
    if (Blockly.Colours.hasOwnProperty(colourProperty)) {
      // Replace all
      text = text.replace(
        new RegExp('\\$colour\\_' + colourProperty, 'g'),
        Blockly.Colours[colourProperty]
      );
    }
  }

  // Inject CSS tag at start of head.
  var cssNode = document.createElement('style');
  document.head.insertBefore(cssNode, document.head.firstChild);

  var cssTextNode = document.createTextNode(text);
  cssNode.appendChild(cssTextNode);
  Blockly.Css.styleSheet_ = cssNode.sheet;
};

/**
 * Set the cursor to be displayed when over something draggable.
 * See See https://github.com/google/blockly/issues/981 for context.
 * @param {Blockly.Css.Cursor} cursor Enum.
 * @deprecated April 2017.
 */
Blockly.Css.setCursor = function(cursor) {
  console.warn('Deprecated call to Blockly.Css.setCursor.' +
    'See https://github.com/google/blockly/issues/981 for context');
};

/**
 * Array making up the CSS content for Blockly.
 */
Blockly.Css.CONTENT = [
  '.blocklySvg {',
    'background-color: var(--blockly-workspace, var(--theme-color-500, $colour_workspace));',
    'outline: none;',
    'overflow: hidden;',  /* IE overflows by default. */
    'position: absolute;',
    'display: block;',
  '}',

  '.blocklyReadonly .blocklyBlockCanvas, .blocklyReadonly .blocklyBubbleCanvas {',
    'pointer-events: none;',
  '}',

  /* Necessary to position the drag surface */
  '.blocklyRelativeWrapper {',
    'position: relative;',
    'width: 100%;',
    'height: 100%;',
  '}',

  '.blocklyWidgetDiv {',
    'display: none;',
    'position: absolute;',
    'z-index: 99999;', /* big value for bootstrap3 compatibility */
  '}',

  '.injectionDiv {',
    'height: 100%;',
    'position: relative;',
    'overflow: hidden;', /* So blocks in drag surface disappear at edges */
    'touch-action: none',
  '}',

  '.blocklyNonSelectable {',
    'user-select: none;',
    '-moz-user-select: none;',
    '-webkit-user-select: none;',
    '-ms-user-select: none;',
  '}',

  '.blocklyWidgetDiv.fieldTextInput {',
    'overflow: hidden;',
    'border: 1px solid;',
    'box-sizing: border-box;',
    'transform-origin: 0 0;',
    '-ms-transform-origin: 0 0;',
    '-moz-transform-origin: 0 0;',
    '-webkit-transform-origin: 0 0;',
  '}',

  '.blocklyWidgetDiv.fieldTextInput.removableTextInput {',
    'overflow: visible;',
    'outline: none;',
  '}',

  '.blocklyTextDropDownArrow {',
    'position: absolute;',
  '}',

  '.blocklyTextRemoveIcon {',
    'position: absolute;',
    'width: 24px;',
    'height: 24px;',
    'top: -40px;',
    'left: 50%;',
    'margin-left: -12px;',
    'cursor: pointer;',
  '}',

  '.blocklyNonSelectable {',
    'user-select: none;',
    '-moz-user-select: none;',
    '-webkit-user-select: none;',
    '-ms-user-select: none;',
  '}',

  /* Block labels are painted here rather than as SVG text; see
     core/text_layer.js.  It sits over the workspace and never takes a click:
     the <text> elements it replaced are still there, just not painted. */
  '.blocklyTextLayerClip {',
    'position: absolute;',
    'pointer-events: none;',
    'overflow: hidden;',
    'z-index: 1;',
  '}',

  '.blocklyTextLayer {',
    'position: absolute;',
    'pointer-events: none;',
  '}',

  /* The line form of the insertion preview; see LINE_PREVIEW in
     core/insertion_marker_manager.js. */
  '.blocklyInsertionLine {',
    /* A glow rather than an outline: it has to read on a block's own colour
       and on the workspace background, and a hard edge on a translucent band
       looks like a sticker rather than a gap.  Breathing makes it obvious
       which gap the block is about to drop into. */
    'fill: rgba(255, 255, 255, 0.7);',
    'filter: drop-shadow(0 0 2px rgba(255, 255, 255, 0.8));',
    'animation: blocklyInsertionGlow 1.1s ease-in-out infinite;',
    'pointer-events: none;',
  '}',

  '@keyframes blocklyInsertionGlow {',
    '0%, 100% {',
      'fill: rgba(255, 255, 255, 0.62);',
      'filter: drop-shadow(0 0 2px rgba(255, 255, 255, 0.75));',
    '}',
    '50% {',
      'fill: rgba(255, 255, 255, 0.97);',
      'filter: drop-shadow(0 0 7px rgba(255, 255, 255, 1));',
    '}',
  '}',

  '.blocklyWsDragSurface {',
    'display: none;',
    'position: absolute;',
    'top: 0;',
    'left: 0;',
    'overflow: hidden;',
    'pointer-events: none;',
  '}',

  '.blocklyWsDragSurfaceInner {',
    'position: absolute;',
    'top: 0;',
    'left: 0;',
    'width: 100%;',
    'height: 100%;',
  '}',

  '.blocklyWsDragSurfaceSvg {',
    'position: absolute;',
    'top: 0;',
    'left: 0;',
    'width: 100%;',
    'height: 100%;',
  '}',
  /* Added as a separate rule with multiple classes to make it more specific
     than a bootstrap rule that selects svg:root. See issue #1275 for context.
     The surface svg must not clip: while the workspace is parked on it the
     content extends well outside its box, and clipping it cuts every block
     off at the edge of the original viewport.
  */
  '.blocklyWsDragSurfaceSvg.blocklyOverflowVisible {',
    'overflow: visible;',
  '}',

  '.blocklyBlockDragSurfaceSvg {',
    'position: absolute;',
    'top: 0;',
    'left: 0;',
    'width: 100%;',
    'height: 100%;',
    'overflow: visible;',
  '}',

  '.blocklyBlockDragSurface {',
    'display: none;',
    'position: absolute;',
    'top: 0;',
    'left: 0;',
    'right: 0;',
    'bottom: 0;',
    'overflow: visible !important;',
    /*
        Fix an issue where the drag surface was preventing hover events for sharing blocks.
        This does not prevent user interaction on the blocks themselves.
    */
    'pointer-events: none;',
    'z-index: 50;', /* Display above the toolbox */
  '}',

  '.blocklyTooltipDiv {',
    'background-color: #ffffc7;',
    'border: 1px solid #ddc;',
    'box-shadow: 4px 4px 20px 1px rgba(0,0,0,.15);',
    'color: #000;',
    'display: none;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 9pt;',
    'opacity: 0.9;',
    'padding: 2px;',
    'position: absolute;',
    'white-space: pre-wrap;',
    'z-index: 100000;', /* big value for bootstrap3 compatibility */
  '}',

  '.blocklyDropDownDiv {',
    'position: fixed;',
    'left: 0;',
    'top: 0;',
    'z-index: 1000;',
    'display: none;',
    'border: 1px solid;',
    'border-radius: 4px;',
    'box-shadow: 0px 0px 8px 1px ' + Blockly.Colours.dropDownShadow + ';',
    'padding: 4px;',
    '-webkit-user-select: none;',
    'min-height: 15px',
  '}',

  '.blocklyDropDownContent {',
    'max-height: 330px;', // @todo: spec for maximum height.
    'position: relative;',
    'box-sizing: border-box;',
    'min-width: 120px;',
    'max-width: 300px;',
    'overflow: hidden',
  '}',
  '.blocklyDropdownInput {',
    'position: absolute;',
    'top: 0;',
    'left: 0;',
    'height: 26px;',
    'width: 100%;',
    'box-sizing: border-box;',
    'border-radius: 6px;',
    'border: none;',
    'outline: none;',
    'padding-left: 6px;',
  '}',
  '.blocklyDropDownArrow {',
    'position: absolute;',
    'left: 0;',
    'top: 0;',
    'width: 16px;',
    'height: 16px;',
    'z-index: -1;',
    'background-color: inherit;',
    'border-color: inherit;',
  '}',

  '.blocklyDropDownButton {',
    'display: inline-block;',
    'float: left;',
    'padding: 0;',
    'margin: 4px;',
    'border-radius: 4px;',
    'outline: none;',
    'border: 1px solid;',
    'transition: box-shadow .1s;',
    'cursor: pointer;',
  '}',

  '.blocklyDropDownButtonHover {',
    'box-shadow: 0px 0px 0px 4px ' + Blockly.Colours.fieldShadow + ';',
  '}',

  '.blocklyDropDownButton:active {',
    'box-shadow: 0px 0px 0px 6px ' + Blockly.Colours.fieldShadow + ';',
  '}',

  '.blocklyDropDownButton > img {',
    'width: 80%;',
    'height: 80%;',
    'margin-top: 5%',
  '}',

  '.blocklyDropDownPlaceholder {',
    'display: inline-block;',
    'float: left;',
    'padding: 0;',
    'margin: 4px;',
  '}',

  '.blocklyNumPadButton {',
    'display: inline-block;',
    'float: left;',
    'padding: 0;',
    'width: 48px;',
    'height: 48px;',
    'margin: 4px;',
    'border-radius: 4px;',
    'background: var(--blockly-numpad-bg, $colour_numPadBackground);',
    'color: var(--blockly-numpad-text, $colour_numPadText);',
    'outline: none;',
    'border: 1px solid var(--blockly-numpad-border, $colour_numPadBorder);',
    'cursor: pointer;',
    'font-weight: 600;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 12pt;',
    '-webkit-tap-highlight-color: rgba(0,0,0,0);',
  '}',

  '.blocklyNumPadButton > img {',
    'margin-top: 10%;',
    'width: 80%;',
    'height: 80%;',
  '}',

  /* 功能键的线条图标、底下一整行的「确定」（field_number.js 的 NUMPAD_BUTTONS）。 */
  '.blocklyNumPadButton > svg {',
    'display: block;',
    'margin: auto;',
  '}',

  '.blocklyNumPadButton.blocklyNumPadOk {',
    'width: calc(100% - 8px);',
    'height: 44px;',
  '}',

  '.blocklyNumPadButton:active {',
    'background: var(--blockly-numpad-active, $colour_numPadActiveBackground);',
    '-webkit-tap-highlight-color: rgba(0,0,0,0);',
  '}',

  '.arrowTop {',
    'border-top: 1px solid;',
    'border-left: 1px solid;',
    'border-top-left-radius: 4px;',
    'border-color: inherit;',
  '}',

  '.arrowBottom {',
    'border-bottom: 1px solid;',
    'border-right: 1px solid;',
    'border-bottom-right-radius: 4px;',
    'border-color: inherit;',
  '}',

  '.valueReportBox {',
    'min-width: 50px;',
    'max-width: 300px;',
    'max-height: 200px;',
    'overflow: auto;',
    'word-wrap: break-word;',
    'text-align: center;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: .8em;',
    'user-select: text;',
  '}',

  '.blocklyResizeSE {',
    'cursor: se-resize;',
    'fill: #aaa;',
  '}',

  '.blocklyResizeSW {',
    'cursor: sw-resize;',
    'fill: #aaa;',
  '}',

  '.blocklyResizeLine {',
    'stroke: #888;',
    'stroke-width: 1;',
  '}',

  '.blocklyHighlightedConnectionPath {',
    'fill: none;',
    'stroke: #fc3;',
    'stroke-width: 4px;',
  '}',

  '.blocklyPath {',
    'stroke-width: 1px;',
  '}',

  '.blocklySelected>.blocklyPathLight {',
    'display: none;',
  '}',

  '.blocklyDraggable {',
    /* backup for browsers (e.g. IE11) that don't support grab */
    'cursor: url("<<<PATH>>>/handopen.cur"), auto;',
    'cursor: grab;',
    'cursor: -webkit-grab;',
    'cursor: -moz-grab;',
  '}',

   '.blocklyDragging {',
    /* backup for browsers (e.g. IE11) that don't support grabbing */
    'cursor: url("<<<PATH>>>/handclosed.cur"), auto;',
    'cursor: grabbing;',
    'cursor: -webkit-grabbing;',
    'cursor: -moz-grabbing;',
  '}',
  /* Changes cursor on mouse down. Not effective in Firefox because of
    https://bugzilla.mozilla.org/show_bug.cgi?id=771241 */
  '.blocklyDraggable:active {',
    /* backup for browsers (e.g. IE11) that don't support grabbing */
    'cursor: url("<<<PATH>>>/handclosed.cur"), auto;',
    'cursor: grabbing;',
    'cursor: -webkit-grabbing;',
    'cursor: -moz-grabbing;',
  '}',
  /* Change the cursor on the whole drag surface in case the mouse gets
     ahead of block during a drag. This way the cursor is still a closed hand.
   */
  '.blocklyBlockDragSurface .blocklyDraggable {',
    /* backup for browsers (e.g. IE11) that don't support grabbing */
    'cursor: url("<<<PATH>>>/handclosed.cur"), auto;',
    'cursor: grabbing;',
    'cursor: -webkit-grabbing;',
    'cursor: -moz-grabbing;',
  '}',

  '.blocklyDragging.blocklyDraggingDelete {',
    'cursor: url("<<<PATH>>>/handdelete.cur"), auto;',
  '}',

  /* 积木上的 ➕➖（FieldPlus）是按钮，不是拖积木的把手。积木栏里的样板点了没反应，
     拖着的时候也不是在点它，这两处照旧跟着积木走。 */
  '.blocklyPlusField {',
    'cursor: pointer;',
  '}',
  '.blocklyFlyout .blocklyPlusField,',
  '.blocklyDragging .blocklyPlusField,',
  '.blocklyBlockDragSurface .blocklyPlusField {',
    'cursor: inherit;',
  '}',

  /* A frame dragged onto the palette, about to be deleted with its stacks. */
  '.blocklyFrameDragBundle.blocklyFrameDeleting {',
    'opacity: 0.5;',
  '}',

  '.blocklyDragging.blocklyDraggingMouseThrough {',
    'pointer-events: none;',
  '}',

  '.blocklyToolboxDelete {',
    'position: relative;',
    'cursor: url("<<<PATH>>>/handdelete.cur"), auto;',
  '}',
  '.blocklyToolboxDelete.nonStickyFlyout::after {',
    'position: absolute;',
    'content: "";',
    'background-image: url("<<<PATH>>>/trash-can.png");',
    'background-repeat: no-repeat;',
    'background-position: center center;',
    'background-size: contain;',
    'top: 0;',
    'left: 0;',
    'width: 100%;',
    'height: 100%;',
    'background-color: rgba(0, 0, 0, 0.2);',
  '}',

  '.blocklyToolboxGrab {',
    'cursor: url("<<<PATH>>>/handclosed.cur"), auto;',
    'cursor: grabbing;',
    'cursor: -webkit-grabbing;',
  '}',

  '.blocklyDragging>.blocklyPath,',
  '.blocklyDragging>.blocklyPathLight {',
    'fill-opacity: 1.0;',
    'stroke-opacity: 1.0;',
  '}',

  '.blocklyDragging>.blocklyPath {',
  '}',

  '.blocklyDisabled>.blocklyPath {',
    'fill-opacity: .5;',
    'stroke-opacity: .5;',
  '}',

  '.blocklyInsertionMarker>.blocklyPath {',
    'stroke: none;',
  '}',

  /* --blk-label：积木配色给这块积木的字色，见 BlockSvg.updateLabelColour_。 */
  '.blocklyText {',
    'fill: var(--blk-label, #fff);',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: var(--blockly-font-size, 12pt);',
    'font-weight: 500;',
  '}',

  '.blocklyTextTruncated {',
    'font-size: calc(var(--blockly-font-size, 12pt) * 0.9167);',
  '}',

  '.blocklyNonEditableText>text {',
    'pointer-events: none;',
  '}',
  '.blocklyNonEditableText>text,',
  '.blocklyEditableText>text {',
    'fill: var(--blockly-text, $colour_text);',
  '}',

  /*
   * 长在积木身上的那种字段（凹槽里的白字）。
   *
   * 两个类都要写：字段不可编辑时组上挂的是 blocklyNonEditableText，上面那条
   * 「两种都用主题文字色」会把它刷成深色 —— 而它底下是积木自己的颜色，不是浅底。
   * 只读地展示一块积木（「制作新的积木」里那块预览）时走的就是这一条。
   */
  '.blocklyEditableText>.blocklyEditableLabel,',
  '.blocklyNonEditableText>.blocklyEditableLabel {',
    'fill: var(--blk-label, #fff);',
  '}',

  '.blocklyDropdownText {',
    'fill: var(--blk-label, #fff) !important;',
  '}',

  '.blocklyBubbleText {',
    'fill: var(--blockly-text, $colour_text);',
  '}',
  '.blocklyFlyout {',
    'position: absolute;',
    'z-index: 20;',
    'transition: .3s;',
  '}',
  '.toolboxBody:hover, .blocklyFlyout:hover {',
    'overflow: visible;',
  '}',
  /* 按 class 选「这个被悬停的积木栏自己的」那块裁剪矩形；id 是一栏一个的，
     见 flyout_vertical.js 的 createDom。 */
  '.blocklyFlyout:hover .blocklyBlockMenuClipRect {',
    'width: 100vw;',
  '}',
  '.blocklyFlyout.blocklyFlyoutHidingAnimation {',
    'opacity: 0;',
    'transform: translateX(-100%) !important;',
  '}',
  '.blocklyFlyoutButton {',
    'fill: none;',
    'pointer-events: all;',
  '}',

  '.blocklyFlyoutButtonBackground {',
      'stroke: var(--g-line-strong, #c6c6c6);',
  '}',

  '.blocklyFlyoutButton .blocklyText {',
    'fill: var(--g-flyout-text, var(--g-text, #575E75));',
  '}',

  '.blocklyFlyoutButtonShadow {',
    'fill: transparent;',
  '}',

  '.blocklyFlyoutButton:hover {',
    'cursor: pointer;',
  '}',

  '.blocklyFlyoutLabel {',
    'cursor: default;',
  '}',

  '.blocklyFlyoutLabelBackground {',
    'opacity: 0;',
  '}',

  '.blocklyTouchTargetBackground {',
    'fill: transparent;',
    'cursor: pointer;',
  '}',

  '.extensionHeaderMenu {',
    'pointer-events: none;',
  '}',

  '.extensionHeaderMenuBackground {',
    'fill: transparent;',
  '}',

  '.extensionHeaderMenuBackground:hover {',
    'fill: #3E495B;',
    'rx: 5px;',
    'ry: 5px;',
  '}',

  '.clickable {',
    'fill: transparent;',
    'cursor: pointer;',
  '}',

  '.extensionTipContainer {',
    'position: fixed;',
    'max-width: 284px;',
    'min-width: 100px;',
    'padding: 16px;',
    'font-size: 12px;',
    'line-height: 18px;',
   ' color: #D1D5DB;',
    'background: #191E25;',
    'border-radius: 8px;',
    'border: 1px solid rgba(46, 54, 68, 0.6);',
    'box-shadow: 0px 4px 15px 2px rgba(0, 0, 0, 0.2);',
    'z-index: 990;',
  '}',

  '.blocklyFlyoutLabelText {',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 14pt;',
    'fill: var(--theme-text-primary);',
    'font-weight: bold;',
  '}',

  /*
    Don't allow users to select text.  It gets annoying when trying to
    drag a block and selected text moves instead.
  */
  '.blocklySvg text, .blocklyBlockDragSurface text, .blocklyFlyout text, .blocklyToolboxDiv text {',
    'user-select: none;',
    '-moz-user-select: none;',
    '-webkit-user-select: none;',
    'cursor: inherit;',
  '}',

  '.blocklyHidden {',
    'display: none;',
  '}',

  '.blocklyFieldDropdown:not(.blocklyHidden) {',
    'display: block;',
  '}',

  '.blocklyIconGroup {',
    'cursor: default;',
  '}',

  '.blocklyIconGroup:not(:hover),',
  '.blocklyIconGroupReadonly {',
    'opacity: .6;',
  '}',

  '.blocklyIconShape {',
    'fill: #00f;',
    'stroke: #fff;',
    'stroke-width: 1px;',
  '}',

  '.blocklyIconSymbol {',
    'fill: #fff;',
  '}',

  '.blocklyMinimalBody {',
    'margin: 0;',
    'padding: 0;',
  '}',

  '.blocklyCommentForeignObject {',
    'position: relative;',
    'z-index: 0;',
  '}',

  '.blocklyCommentRect {',
    'fill: #E7DE8E;',
    'stroke: #bcA903;',
    'stroke-width: 1px',
  '}',

  '.blocklyCommentTarget {',
    'fill: transparent;',
    'stroke: #bcA903;',
  '}',

  '.blocklyCommentTargetFocused {',
    'fill: none;',
  '}',

  '.blocklyCommentHandleTarget {',
    'fill: none;',
  '}',

  '.blocklyCommentHandleTargetFocused {',
    'fill: transparent;',
  '}',

  '.blocklyFocused>.blocklyCommentRect {',
    'fill: #B9B272;',
    'stroke: #B9B272;',
  '}',

  '.blocklySelected>.blocklyCommentTarget {',
    'stroke: #fc3;',
    'stroke-width: 3px;',
  '}',


  '.blocklyCommentTextarea {',
    'background-color: #fef49c;',
    'border: 0;',
    'outline: 0;',
    'margin: 0;',
    'padding: 3px;',
    'resize: none;',
    'display: block;',
    'overflow: hidden;',
  '}',

  '.blocklyCommentDeleteIcon {',
    'cursor: pointer;',
    'fill: #000;',
    'display: none',
  '}',

  '.blocklySelected > .blocklyCommentDeleteIcon {',
    'display: block',
  '}',

  '.blocklyDeleteIconShape {',
    'fill: #000;',
    'stroke: #000;',
    'stroke-width: 1px;',
  '}',

  '.blocklyDeleteIconShape.blocklyDeleteIconHighlighted {',
    'stroke: #fc3;',
  '}',

  // Scratch Comments

  '.scratchCommentForeignObject {',
    'position: relative;',
  '}',

  '.scratchCommentBody {',
    'background-color: #fef49c !important;',
    'border-radius: 4px;',
  '}',

  '.scratchCommentRect {',
    'fill: #fef49c;',
  '}',

  '.scratchCommentTarget {',
    'fill: transparent;',
  '}',

  '.scratchWorkspaceCommentBorder {',
    'stroke: #bcA903;',
    'stroke-width: 1px;',
  '}',

  '.scratchCommentTargetFocused {',
    'fill: none;',
  '}',

  '.scratchCommentTopBar {',
    'fill: #000000;',
    'fill-opacity: 0.1',
  '}',

  '.scratchCommentText {',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 12pt;',
    'font-weight: 400;',
  '}',

  '.scratchCommentTextarea {',
    'background-color: #fef49c;',
    'border: 0;',
    'outline: 0;',
    'padding: 0;',
    'resize: none;',
    'overflow: hidden;',
  '}',

  '.scratchCommentTextarea::placeholder {',
    'color: rgba(0,0,0,0.5);',
    'font-style: italic;',
  '}',

  '.scratchCommentResizeSE {',
    'cursor: se-resize;',
    'fill: transparent;',
  '}',

  '.scratchCommentResizeSW {',
    'cursor: sw-resize;',
    'fill: transparent;',
  '}',

  /*
   * 就在积木里改那一格时用的输入框（见 field_textinput.js 的 showInlineEditor_）。
   *
   * 它装在字段自己的 <foreignObject> 里，所以铺满就是贴着这一格。字体和 .blocklyText
   * 一模一样，底色透明 —— 底下就是积木自己那块颜色，看上去只是多了一个光标。
   */
  '.blocklyInlineInput {',
    'display: block;',
    'box-sizing: border-box;',
    'width: 100%;',
    'height: 100%;',
    'padding: 0;',
    'margin: 0;',
    'border: 0;',
    'outline: none;',
    'background: transparent;',
    'text-align: center;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: var(--blockly-font-size, 12pt);',
    'font-weight: 500;',
    'line-height: 1;',
  '}',

  '.blocklyInlineInput::selection {',
    'background: rgba(0, 0, 0, 0.22);',
  '}',

  /* 直接长在积木身上的那种是白字，选中得用一层薄白，深色底上才看得见。 */
  '.blocklyInlineInput.blocklyInlineOnBlock::selection {',
    'background: rgba(255, 255, 255, 0.32);',
  '}',

  '.blocklyHtmlInput {',
    'border: none;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 12px;',
    'height: 100%;',
    'margin: 0;',
    'outline: none;',
    'box-sizing: border-box;',
    'width: 100%;',
    'text-align: center;',
    'color: #242731;',
    'font-weight: 500;',
  '}',

  /* 白字凹槽里的编辑器：默认那层亮蓝选中在积木色上太刺眼，换成一层薄白。 */
  '.blocklyHtmlInput.blocklyLabelInput::selection {',
    'background: rgba(255, 255, 255, 0.32);',
    'color: #fff;',
  '}',

  /*
    多行编辑器。要和上面那个单行 <input> 长得一模一样：
    没有 resize 手柄、没有滚动条、没有内边距、和 input 一样是块级铺满。
    行高和上下内边距由 fitEditorHeight_ 按内容现算，这里不写死。
  */
  /*
   * 不折行。
   *
   * 折行开着的话，编辑器的高度跟的是「折出来多少行」而不是「值里有几个换行」——
   * 一段一个换行都没有的长文本会撑成十几行、盖住整块积木，而用户从没按过换行。
   * 那样「Shift+Enter 才换行」这条约定就自相矛盾了。改成 pre 之后，单行值永远
   * 是一行，长了横向滚动，跟原来那个 <input> 的行为一致。
   *
   * 滚动条藏起来：<input> 也是这么滚的，露一条滚动条在 21px 高的框里很难看。
   */
  '.blocklyHtmlTextarea {',
    'resize: none;',
    'overflow-x: auto;',
    'overflow-y: hidden;',
    'white-space: pre;',
    'padding: 0;',
    'display: block;',
    'vertical-align: top;',
    'scrollbar-width: none;',
  '}',

  '.blocklyHtmlTextarea::-webkit-scrollbar {',
    'display: none;',
  '}',

  /*
    包着多行编辑器的那层壳。

    内联状态下它什么也不做：贴满 WidgetDiv 的内容盒、不裁剪、不滚动，textarea 的
    height:100% / width:100% 照样落在原来那个盒子上，画出来一个像素都不差。它存在
    只是为了展开面板时不用给 textarea 换父节点（换一次就丢焦点、丢选区、丢撤销栈）。
  */
  '.blocklyFieldEditorScroll {',
    'position: absolute;',
    'left: 0;',
    'top: 0;',
    'right: 0;',
    'bottom: 0;',
  '}',

  /*
    长文本展开面板。见 field_textinput.js 里那段说明。

    外框和头部的颜色是运行时按积木自己的颜色写上去的（paintPanel_），内容区仍然是
    白的 —— 和内联编辑器一样，读起来才是「同一个字段被放大了」，而不是一个凭空冒
    出来的对话框。

    这条规则必须排在 .blocklyWidgetDiv.fieldTextInput 后面：两者特异度相同，靠先
    后决定谁说了算（圆角和阴影都要覆盖掉药丸那一套）。
  */
  '.blocklyWidgetDiv.blocklyFieldPanel {',
    'overflow: hidden;',
    'box-sizing: border-box;',
    'background: #FFFFFF;',
    /* 圆角和两层投影是运行时写的（paintPanel_ / setPanelFocusRing_）。 */
    /* 动的只有 transform / opacity / 几何量，先告诉合成器一声。 */
    'will-change: transform, opacity, width, height;',
  '}',

  '.blocklyFieldPanelHeader {',
    'position: absolute;',
    'box-sizing: border-box;',
    'display: flex;',
    'align-items: center;',
    'justify-content: space-between;',
    'padding: 0 6px 0 11px;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 11.5px;',
    'font-weight: 600;',
    'letter-spacing: 0.3px;',
    'color: rgba(255, 255, 255, 0.95);',
    'text-shadow: 0 1px 0 rgba(0, 0, 0, 0.10);',
    'cursor: default;',
    'user-select: none;',
    '-webkit-user-select: none;',
  '}',

  /*
    头部和内容区之间的过渡：一层 4px 的极淡渐变，不是硬碰硬地拼在一起。画在头部下沿
    的外面，所以查找栏滑出来的时候它压在查找栏顶上，正好也是同一个作用。
  */
  '.blocklyFieldPanelHeader::after {',
    'content: "";',
    'position: absolute;',
    'left: 0;',
    'right: 0;',
    'top: 100%;',
    'height: 4px;',
    'pointer-events: none;',
    'background: linear-gradient(180deg, rgba(20, 22, 34, 0.055),' +
        ' rgba(20, 22, 34, 0));',
  '}',

  '.blocklyFieldPanelTitle {',
    'overflow: hidden;',
    'white-space: nowrap;',
    'text-overflow: ellipsis;',
  '}',

  '.blocklyFieldPanelActions {',
    'flex: none;',
    'display: flex;',
    'align-items: center;',
    'gap: 2px;',
    'padding-left: 10px;',
  '}',

  /*
    头部那两个小按钮。里面装的是 14px 的线条 SVG 图标（见 field_textinput.js 的
    panelIcon_）：一个 `M` 字母和一个空心方块在 20px 见方里读不出是什么意思，线条图
    标才认得出来。悬停给一层白色蒙版，按下态（等宽开着 / 已最大化）更实一点。
  */
  '.blocklyFieldPanelBtn {',
    'width: 20px;',
    'height: 20px;',
    'display: flex;',
    'align-items: center;',
    'justify-content: center;',
    'border-radius: 5px;',
    'line-height: 1;',
    'color: rgba(255, 255, 255, 0.78);',
    'cursor: pointer;',
    'transition: background-color 0.14s ease, color 0.14s ease;',
  '}',

  '.blocklyFieldPanelBtn:hover {',
    'background: rgba(255, 255, 255, 0.20);',
    'color: #FFFFFF;',
  '}',

  '.blocklyFieldPanelBtnOn {',
    'background: rgba(255, 255, 255, 0.28);',
    'color: #FFFFFF;',
  '}',

  '.blocklyFieldPanelBtn svg {',
    'display: block;',
    'pointer-events: none;',
  '}',

  /* 查找栏。关着的时候高度是 0（layoutPanel_ 给的），所以点不到也看不见。 */
  '.blocklyFieldPanelSearch {',
    'position: absolute;',
    'box-sizing: border-box;',
    'display: flex;',
    'align-items: center;',
    'gap: 8px;',
    'overflow: hidden;',
    'padding: 0 8px 0 13px;',
    'background: #F5F6FA;',
    /*
      收起时高度是 0，边框放在这里的话 border-box 也压不掉它自己那 1px，头部底下会
      多出一条谁也解释不了的细线。所以边框只在展开态上。
    */
    'border-bottom: 0 solid #E6E8F0;',
    'opacity: 0;',
    'transform: translateY(-6px);',
    'transition: opacity 0.19s cubic-bezier(0.2, 0.8, 0.3, 1),',
        ' transform 0.19s cubic-bezier(0.2, 0.8, 0.3, 1);',
  '}',

  '.blocklyFieldPanelSearchOn {',
    'opacity: 1;',
    'transform: translateY(0);',
    'border-bottom-width: 1px;',
  '}',

  '.blocklyFieldPanelSearchInput {',
    'flex: 1 1 auto;',
    'min-width: 0;',
    'height: 22px;',
    'box-sizing: border-box;',
    'padding: 0 8px;',
    'border: 1px solid #DCDFEA;',
    'border-radius: 5px;',
    'background: #FFFFFF;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 12px;',
    'color: #242731;',
    'outline: none;',
  '}',

  '.blocklyFieldPanelSearchCount {',
    'flex: none;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 11px;',
    'font-variant-numeric: tabular-nums;',
    'white-space: nowrap;',
  '}',

  '.blocklyFieldPanelSearchClose {',
    'flex: none;',
    'width: 20px;',
    'height: 20px;',
    'color: #9A9EAF;',
  '}',

  '.blocklyFieldPanelSearchClose:hover {',
    'background: rgba(0, 0, 0, 0.07);',
    'color: #4B4F60;',
  '}',

  /*
    面板的滚动区。

    **整个面板只有这一个滚动条**：行号栏、高亮背板、textarea 三块都躺在它里面，各自
    撑到内容的完整高度，谁也不自己滚。滚动因此是这一个层的原生滚动，三块一起动 ——
    零 JS、零延迟。以前是 textarea 自己滚、行号栏用 transform 去追它，而滚动跑在合成
    器线程、scroll 事件事后才到主线程，行号永远慢至少一帧。

    scrollbar-gutter 常驻，这样内容盒的宽度和有没有溢出无关，折行位置才稳定。
  */
  '.blocklyFieldPanelScroll {',
    'overflow-x: hidden;',
    'overflow-y: auto;',
    'scrollbar-width: thin;',
    'scrollbar-gutter: stable;',
  '}',

  '.blocklyFieldPanelScroll::-webkit-scrollbar {',
    'display: block;',
    'width: 8px;',
  '}',

  '.blocklyFieldPanelScroll::-webkit-scrollbar-thumb {',
    'background: rgba(0, 0, 0, 0.18);',
    'border-radius: 4px;',
  '}',

  '.blocklyFieldPanelScroll::-webkit-scrollbar-thumb:hover {',
    'background: rgba(0, 0, 0, 0.30);',
  '}',

  /* 撑滚动高度用的空占位块（见 buildPanelDom_）。 */
  '.blocklyFieldPanelSpacer {',
    'width: 0;',
    'pointer-events: none;',
  '}',

  /* 行号栏。颜色压得很淡，它只是坐标轴，不该和内容抢。 */
  '.blocklyFieldPanelGutter {',
    'position: absolute;',
    'box-sizing: border-box;',
    'overflow: hidden;',
    'background: #FBFBFD;',
    'border-right: 1px solid #EFF0F5;',
    'user-select: none;',
    '-webkit-user-select: none;',
  '}',

  '.blocklyFieldPanelGutterInner {',
    'position: absolute;',
    'left: 0;',
    'top: 0;',
    'right: 0;',
  '}',

  /* 行盒高度和 line-height 是 JS 按 textarea 真正的行高写的，这里不写死。 */
  '.blocklyFieldPanelLineNo {',
    'position: absolute;',
    'left: 0;',
    'right: 8px;',
    'text-align: right;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 11px;',
    'font-variant-numeric: tabular-nums;',
    'color: #B9BDCC;',
    'cursor: pointer;',
  '}',

  '.blocklyFieldPanelLineNo:hover {',
    'color: #6C7186;',
    'background: rgba(0, 0, 0, 0.04);',
  '}',

  /*
    高亮背板。

    一块和 textarea 同字体、同宽度、同内边距、同折行规则的 div，垫在**透明底色**的
    textarea 底下。查找命中的片段在这里画成 <mark> 透出来 —— textarea 里没法给一段
    文字上色，这是唯一的办法。行号也是读这里每个逻辑行的 offsetTop 来对齐的。
    文字本身是透明的，画出来的只有 mark。

    排版那一堆属性（字体、行高、字距、内边距、折行规则）是 JS 逐项从 textarea 的
    computed style 抄过来的，这里一个都不写死：写死的值和 textarea 差一点点，每折
    一行就累积一次，行号越往下偏得越多。
  */
  '.blocklyFieldPanelMirror {',
    'position: absolute;',
    'box-sizing: border-box;',
    'overflow: hidden;',
    'pointer-events: none;',
    'color: transparent;',
  '}',

  '.blocklyFieldPanelMirror mark {',
    'color: transparent;',
    'background: rgba(255, 208, 0, 0.45);',
    'border-radius: 2px;',
  '}',

  '.blocklyFieldPanelMirror mark.blocklyFieldPanelMarkCur {',
    'background: rgba(255, 138, 0, 0.62);',
    'box-shadow: 0 0 0 1px rgba(220, 110, 0, 0.55);',
  '}',

  /* 状态栏：左边是「行 x : 列 y · n 行 · n 字」，右边是快捷键提示，共用一条。 */
  '.blocklyFieldPanelStatus {',
    'position: absolute;',
    'box-sizing: border-box;',
    'display: flex;',
    'align-items: center;',
    'justify-content: space-between;',
    'gap: 10px;',
    // 右边多留 22px 给那个拖动把手，不然提示文字会钻到它底下、还被圆角切掉一截。
    'padding: 0 22px 0 12px;',
    'border-top: 1px solid #EBECF2;',
    'background: #FAFAFC;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    // 12px 而不是 11：11px 的灰字配 26px 的条太瘦，和头部、内容那两档比例接不上。
    'font-size: 12px;',
    'letter-spacing: 0.1px;',
    'color: #7C8195;',
    'cursor: default;',
    'user-select: none;',
    '-webkit-user-select: none;',
  '}',

  '.blocklyFieldPanelPos {',
    'flex: none;',
    'font-variant-numeric: tabular-nums;',
    'color: #5F657A;',
  '}',

  '.blocklyFieldPanelHint {',
    'flex: 0 1 auto;',
    'overflow: hidden;',
    'white-space: nowrap;',
    'text-overflow: ellipsis;',
    'font-size: 11px;',
    'color: #9195A8;',
  '}',

  /* 拖动带：四条边、四个角。只有右下角画了记号，其余平时看不见。 */
  '.blocklyFieldPanelGrip {',
    'position: absolute;',
  '}',

  '.blocklyFieldPanelGrip-e,',
  '.blocklyFieldPanelGrip-w {',
    'cursor: ew-resize;',
  '}',

  '.blocklyFieldPanelGrip-s,',
  '.blocklyFieldPanelGrip-n {',
    'cursor: ns-resize;',
  '}',

  '.blocklyFieldPanelGrip-se,',
  '.blocklyFieldPanelGrip-nw {',
    'cursor: nwse-resize;',
    'z-index: 1;',
  '}',

  '.blocklyFieldPanelGrip-sw,',
  '.blocklyFieldPanelGrip-ne {',
    'cursor: nesw-resize;',
    'z-index: 1;',
  '}',

  /* 四条边平时看不见，鼠标压上去才浮出一小条，免得画面变吵。 */
  '.blocklyFieldPanelGrip-e::after,',
  '.blocklyFieldPanelGrip-w::after,',
  '.blocklyFieldPanelGrip-n::after,',
  '.blocklyFieldPanelGrip-s::after {',
    'content: "";',
    'position: absolute;',
    'border-radius: 2px;',
    'background: #C4C8D6;',
    'opacity: 0;',
    'transition: opacity 0.15s ease;',
  '}',

  '.blocklyFieldPanelGrip-e::after {',
    'top: 50%;',
    'right: 2px;',
    'margin-top: -16px;',
    'width: 3px;',
    'height: 32px;',
  '}',

  '.blocklyFieldPanelGrip-w::after {',
    'top: 50%;',
    'left: 2px;',
    'margin-top: -16px;',
    'width: 3px;',
    'height: 32px;',
  '}',

  '.blocklyFieldPanelGrip-s::after {',
    'left: 50%;',
    'bottom: 2px;',
    'margin-left: -16px;',
    'height: 3px;',
    'width: 32px;',
  '}',

  /* 上边压在积木色的头部上，浮出来的那一条用白色。 */
  '.blocklyFieldPanelGrip-n::after {',
    'left: 50%;',
    'top: 1px;',
    'margin-left: -16px;',
    'height: 2px;',
    'width: 32px;',
    'background: rgba(255, 255, 255, 0.7);',
  '}',

  '.blocklyFieldPanelGrip-e:hover::after,',
  '.blocklyFieldPanelGrip-w:hover::after,',
  '.blocklyFieldPanelGrip-n:hover::after,',
  '.blocklyFieldPanelGrip-s:hover::after {',
    'opacity: 1;',
  '}',

  /*
    右下角那个把手：六个点排成三角。原来那两道折线几乎看不见。

    离角 6px 而不是 3px —— 面板的圆角是 12px 加 overflow:hidden，贴到 3px 的点正好
    落在被切掉的那一块弧外面，画了等于没画。
  */
  '.blocklyFieldPanelGrip-se::after {',
    'content: "";',
    'position: absolute;',
    'right: 6px;',
    'bottom: 6px;',
    'width: 2px;',
    'height: 2px;',
    'border-radius: 1px;',
    'background: #9BA0B3;',
    'box-shadow: -4px 0 0 #9BA0B3, 0 -4px 0 #9BA0B3, -8px 0 0 #9BA0B3,',
        ' -4px -4px 0 #9BA0B3, 0 -8px 0 #9BA0B3;',
  '}',

  '.blocklyFieldPanelGrip-se:hover::after {',
    'background: #6E7488;',
    'box-shadow: -4px 0 0 #6E7488, 0 -4px 0 #6E7488, -8px 0 0 #6E7488,',
        ' -4px -4px 0 #6E7488, 0 -8px 0 #6E7488;',
  '}',

  /*
    面板里的内容区。

    底色必须透明 —— 高亮画在背板上，靠透过来才看得见。它自己不挂滚动条：高度就是内容
    的完整高度，滚的是外面那个 .blocklyFieldPanelScroll。
  */
  '.blocklyFieldPanel .blocklyHtmlTextarea {',
    'text-align: left;',
    'background: transparent;',
    'color: #22252F;',
  '}',

  '.blocklyFieldPanel .blocklyHtmlTextarea::placeholder {',
    'color: #B7BAC7;',
    'font-weight: 400;',
  '}',

  /*
    选区用积木自己的淡色，不用浏览器默认那一片深蓝 —— 打开编辑器就是全选，一片深蓝
    压在白底上非常扎眼，而且和面板的配色完全不搭。具体颜色由 paintPanel_ 按积木色写
    进那个自定义属性；`::selection` 只能写在样式表里，所以只能这么递。
  */
  '.blocklyFieldPanel .blocklyHtmlTextarea::selection {',
    'background: var(--blocklyFieldPanelSel, rgba(80, 130, 240, 0.26));',
  '}',

  /* 编辑期间给所属的那块积木一圈高光，让人知道在编哪一块。 */
  '.blocklyFieldPanelSource {',
    'filter: drop-shadow(0 0 2px rgba(255, 255, 255, 0.95))' +
        ' drop-shadow(0 0 8px rgba(255, 255, 255, 0.7));',
  '}',

  /* 说了少动画就别动。JS 那边也会跳过动画，这里兜住 CSS 写死的那部分。 */
  '@media (prefers-reduced-motion: reduce) {',
    '.blocklyWidgetDiv.blocklyFieldPanel,',
    '.blocklyWidgetDiv.blocklyFieldPanel *,',
    '.blocklyFieldPanelHeader,',
    '.blocklyFieldPanelSearch,',
    '.blocklyFieldPanelStatus,',
    '.blocklyFieldPanelGrip {',
      'transition: none !important;',
    '}',
  '}',

  '.blocklyMainBackground {',
    'stroke-width: 1;',
  '}',

  '.blocklyMutatorBackground {',
    'fill: #fff;',
    'stroke: #ddd;',
    'stroke-width: 1;',
  '}',

  '.blocklyFlyoutBackground {',
    'fill: var(--blockly-flyout, #F9F9F9);',
    'fill-opacity: var(--blockly-flyout-opacity, 0);',
  '}',

  '.blocklyMainWorkspaceScrollbar {',
    'z-index: 20;',
  '}',

  '.blocklyFlyoutScrollbar {',
    'z-index: 30;',
  '}',

  '.blocklyFlyoutScrollbar.blocklyFlyoutScrollbarHidingAnimation {',
    'transform: translateX(-100%) !important;',
  '}',

  '.blocklyScrollbarHorizontal, .blocklyScrollbarVertical {',
    'position: absolute;',
    'outline: none;',
  '}',

  '.blocklyScrollbarBackground {',
    'opacity: 0;',
  '}',

  '.blocklyScrollbarHandle {',
    'fill: var(--theme-text-primary);',
    'fill-opacity: 0.3;',
  '}',

  '.blocklyScrollbarBackground:hover+.blocklyScrollbarHandle,',
  '.blocklyScrollbarHandle:hover {',
    'fill: var(--blockly-scrollbar-hover, $colour_scrollbarHover);',
  '}',

  '.blocklyZoom>image {',
    'opacity: 1;',
    'cursor: pointer;',
  '}',

  '.blocklyZoom image:nth-child(2) {',
    'transform: translateY(8px);',
  '}',

  '.blocklyZoom image:nth-child(3) {',
      'transform: translateY(-8px);',
  '}',

  /* Darken flyout scrollbars due to being on a grey background. */
  /* By contrast, workspace scrollbars are on a white background. */
  '.blocklyFlyout .blocklyScrollbarHandle {',
    'fill: #bbb;',
  '}',

  '.blocklyFlyout .blocklyScrollbarBackground:hover+.blocklyScrollbarHandle,',
  '.blocklyFlyout .blocklyScrollbarHandle:hover {',
    'fill: #aaa;',
  '}',

  '.blocklyInvalidInput {',
    'background: #faa;',
  '}',

  '.blocklyAngleCircle {',
    'stroke: ' + Blockly.Colours.motion.tertiary + ';',
    'stroke-width: 1;',
    'fill: ' + Blockly.Colours.motion.secondary + ';',
  '}',

  '.blocklyAngleCenterPoint {',
    'stroke: #fff;',
    'stroke-width: 1;',
    'fill: #fff;',
  '}',

  '.blocklyAngleDragHandle {',
    'stroke: #fff;',
    'stroke-width: 5;',
    'stroke-opacity: 0.25;',
    'fill: #fff;',
    'cursor: pointer;',
  '}',

  '.blocklyAngleDragArrow {',
    'pointer-events: none',
  '}',

  '.blocklyAngleMarks {',
    'stroke: #fff;',
    'stroke-width: 1;',
    'stroke-opacity: 0.5;',
  '}',

  '.blocklyAngleGauge {',
    'fill: #fff;',
    'fill-opacity: 0.20;',
  '}',

  '.blocklyAngleLine {',
    'stroke: #fff;',
    'stroke-width: 1;',
    'stroke-linecap: round;',
    'pointer-events: none;',
  '}',

  '.blocklyContextMenu {',
    'border-radius: 4px;',
    'max-height: 100%;',
  '}',

  '.blocklyDropdownMenu {',
    'padding: 0 !important;',
    'max-height: 300px !important;',
    'overflow: auto !important;',
  '}',
  '.blocklyDropdownMenuWithSearch {',
    'margin-top: 30px;',
  '}',
  '.blocklyDropdownMenu::-webkit-scrollbar {',
    ' display: none;',
  '}',
  '.blocklyDropdownSearchInput',
    'padding: 8px !important;',
  '}',

  '.blocklyDropDownNumPad {',
    'background-color: var(--blockly-numpad-bg, $colour_numPadBackground);',
  '}',

  /* Override the default Closure URL. */
  '.blocklyWidgetDiv .goog-option-selected .goog-menuitem-checkbox,',
  '.blocklyWidgetDiv .goog-option-selected .goog-menuitem-icon {',
    'background: url(<<<PATH>>>/sprites.png) no-repeat -48px -16px !important;',
  '}',

  '.keyboard-shortcuts-item {',
    'display: flex;',
    'justify-content: space-between;',
  '}',

  '.keyboard-shortcuts {',
    'color: var(--theme-color-g500, #6B7280);',
  '}',

  /* Category tree in Toolbox. */
  '.blocklyToolboxDiv {',
    'color: var(--blockly-toolbox-text, $colour_toolboxText);',
    'position: absolute;',
    'background: var(--blockly-toolbox, var(--theme-color-300));',
    'border: 1px solid var(--theme-color-200);',
    'border-radius: 8px;',
    'display: flex;',
    'flex-direction: column;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'z-index: 40;', /* so blocks go over toolbox when dragging */
    '-webkit-tap-highlight-color: transparent;', /* issue #1345 */
    'transition: width 0.2s;',
  '}',

  '.blocklyToolboxDiv.collapsed .toolboxSwitchButton {',
    'transform: rotate(180deg);',
  '}',

  '.blocklyTreeRoot {',
    'padding: 4px 0;',
  '}',

  '.blocklyTreeRoot:focus {',
    'outline: none;',
  '}',

  '.blocklyTreeRow {',
    'height: 22px;',
    'line-height: 22px;',
    'margin-bottom: 3px;',
    'padding-right: 8px;',
    'white-space: nowrap;',
  '}',

  '.blocklyHorizontalTree {',
    'float: left;',
    'margin: 1px 5px 8px 0;',
  '}',

  '.blocklyHorizontalTreeRtl {',
    'float: right;',
    'margin: 1px 0 8px 5px;',
  '}',

  '.blocklyToolboxDiv[dir="RTL"] .blocklyTreeRow {',
    'margin-left: 8px;',
  '}',

  '.blocklyTreeRow:not(.blocklyTreeSelected):hover {',
    'background-color: #e4e4e4;',
  '}',

  '.blocklyTreeSeparator {',
    'border-bottom: solid #e5e5e5 1px;',
    'height: 0;',
    'margin: 5px 0;',
  '}',

  '.blocklyTreeSeparatorHorizontal {',
    'border-right: solid #e5e5e5 1px;',
    'width: 0;',
    'padding: 5px 0;',
    'margin: 0 5px;',
  '}',

  '.blocklyTreeIcon {',
    'background-image: url(<<<PATH>>>/sprites.png);',
    'height: 16px;',
    'vertical-align: middle;',
    'width: 16px;',
  '}',

  '.blocklyTreeIconClosedLtr {',
    'background-position: -32px -1px;',
  '}',

  '.blocklyTreeIconClosedRtl {',
    'background-position: 0px -1px;',
  '}',

  '.blocklyTreeIconOpen {',
    'background-position: -16px -1px;',
  '}',

  '.blocklyTreeSelected>.blocklyTreeIconClosedLtr {',
    'background-position: -32px -17px;',
  '}',

  '.blocklyTreeSelected>.blocklyTreeIconClosedRtl {',
    'background-position: 0px -17px;',
  '}',

  '.blocklyTreeSelected>.blocklyTreeIconOpen {',
    'background-position: -16px -17px;',
  '}',

  '.blocklyTreeIconNone,',
  '.blocklyTreeSelected>.blocklyTreeIconNone {',
    'background-position: -48px -1px;',
  '}',

  '.blocklyTreeLabel {',
    'cursor: default;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 16px;',
    'padding: 0 3px;',
    'vertical-align: middle;',
  '}',

  '.blocklyToolboxDelete .blocklyTreeLabel {',
    'cursor: url("<<<PATH>>>/handdelete.cur"), auto;',
  '}',

  '.blocklyTreeSelected .blocklyTreeLabel {',
    'color: #fff;',
  '}',

  /*
   * 积木颜色拾色面板（core/field_colour_slider.js）。
   *
   * 宿主是深色的，所以一格颜色都不写死 —— 全部走 --theme-* 变量（gandi-gui 的
   * theme.css 把它们接到自己的调色板上，自定义主题也是改那一份）。回落值给的是
   * 深色那套，万一宿主没提供变量，至少还是一块深色板子而不是半透明的白。
   */
  '.scratchColourPicker {',
    'width: 210px;',
    'padding: 2px 2px 4px;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'color: var(--theme-text-primary, #ffffff);',
  '}',

  '.scratchColourPickerHeader {',
    'display: flex;',
    'align-items: center;',
    'margin-bottom: 12px;',
  '}',

  /* 当前颜色。内描边是为了让纯白和纯黑在深色板子上都还有个边界。 */
  '.scratchColourPickerPreview {',
    'flex: 0 0 auto;',
    'width: 26px;',
    'height: 26px;',
    'margin-right: 6px;',
    'border-radius: 7px;',
    'box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.22),',
        'inset 0 0 0 2px rgba(0, 0, 0, 0.28);',
  '}',

  '.scratchColourPickerHex {',
    'flex: 1 1 auto;',
    'min-width: 0;',
    'height: 26px;',
    'padding: 0 8px;',
    'box-sizing: border-box;',
    'font-family: ui-monospace, SFMono-Regular, Consolas, "Courier New", monospace;',
    'font-size: 12px;',
    'letter-spacing: 0.04em;',
    'text-transform: uppercase;',
    'color: var(--theme-text-primary, #ffffff);',
    'background: var(--theme-color-200, #3e495b);',
    'border: 1px solid transparent;',
    'border-radius: 7px;',
    'outline: none;',
    'transition: border-color 0.12s ease;',
  '}',

  '.scratchColourPickerHex::placeholder {',
    'color: var(--theme-color-g400, #9ca3af);',
  '}',

  '.scratchColourPickerHex:focus {',
    'border-color: var(--theme-brand-color, #2d8cff);',
  '}',

  /* 打了一半、还认不出是个颜色。只标框，字段的值一个字节都没动。 */
  '.scratchColourPickerHexBad {',
    'border-color: var(--theme-error-color, #fa594c);',
  '}',

  '.scratchEyedropper {',
    'flex: 0 0 auto;',
    'display: flex;',
    'align-items: center;',
    'justify-content: center;',
    'width: 26px;',
    'height: 26px;',
    'margin-left: 6px;',
    'padding: 0;',
    'color: var(--theme-color-g400, #9ca3af);',
    'background: var(--theme-color-200, #3e495b);',
    'border: 1px solid transparent;',
    'border-radius: 7px;',
    'outline: none;',
    'cursor: pointer;',
    'transition: color 0.12s ease, background 0.12s ease;',
  '}',

  '.scratchEyedropper:hover {',
    'color: var(--theme-text-primary, #ffffff);',
    'background: var(--theme-color-150, #3f4654);',
  '}',

  '.scratchColourPickerLabel {',
    'display: flex;',
    'align-items: baseline;',
    'justify-content: space-between;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 11px;',
    'color: var(--theme-color-g400, #9ca3af);',
    'margin: 0 0 5px;',
  '}',

  '.scratchColourPickerLabelText {',
    'font-weight: 600;',
  '}',

  '.scratchColourPickerReadout {',
    'font-family: ui-monospace, SFMono-Regular, Consolas, "Courier New", monospace;',
    'font-size: 11px;',
    'color: var(--theme-text-primary, #ffffff);',
  '}',

  /*
   * 滑杆本体是 goog.ui.Slider 画的，它按 offsetWidth 和滑块宽度算位置，所以这里
   * 只能改看得见的部分（圆角、阴影），宽高改了它自己会跟上。
   */
  '.blocklyDropDownDiv .goog-slider-horizontal {',
    'position: relative;',
    'width: 210px;',
    'height: 12px;',
    'margin: 0 0 12px;',
    'border-radius: 6px;',
    'outline: none;',
    'box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.3);',
  '}',

  '.blocklyDropDownDiv .goog-slider-horizontal .goog-slider-thumb {',
    'position: absolute;',
    'top: -3px;',
    'width: 18px;',
    'height: 18px;',
    'background-color: #ffffff;',
    'border-radius: 50%;',
    'box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5), inset 0 0 0 1px rgba(0, 0, 0, 0.18);',
    'transition: transform 0.1s ease;',
  '}',

  '.blocklyDropDownDiv .goog-slider-horizontal:active .goog-slider-thumb {',
    'transform: scale(1.12);',
  '}',

  '.scratchColourPickerSwatches {',
    'display: flex;',
    'flex-wrap: wrap;',
    'gap: 6px;',
    'width: 210px;',
  '}',

  /* 固定预设。跟滑杆之间划一条线：上面是调，下面是挑。 */
  '.scratchColourPickerPresets {',
    'padding-top: 10px;',
    'border-top: 1px solid var(--theme-color-200, #3e495b);',
  '}',

  /*
   * 「最近用过」的小标题。三排格子挨在一起时，第三排在读者眼里就是同一张色板的
   * 第三行 —— 只加间距或者只画一条线都不够，线上下都是格子，说明不了下面这排是
   * 另一回事。所以一条线加一个标签，两样一起上。整段只在有内容时才画。
   */
  '.scratchColourPickerSectionLabel {',
    'margin-top: 12px;',
    'padding-top: 10px;',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 11px;',
    'font-weight: 600;',
    'color: var(--theme-color-g400, #9ca3af);',
    'border-top: 1px solid var(--theme-color-200, #3e495b);',
  '}',

  '.scratchColourPickerRecent {',
    'margin-top: 7px;',
  '}',

  '.scratchColourPickerSwatch {',
    'width: 18px;',
    'height: 18px;',
    'padding: 0;',
    'border: none;',
    'border-radius: 5px;',
    'outline: none;',
    'cursor: pointer;',
    'box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.18),',
        'inset 0 0 0 2px rgba(0, 0, 0, 0.24);',
    'transition: transform 0.1s ease;',
  '}',

  '.scratchColourPickerSwatch:hover {',
    'transform: scale(1.18);',
  '}',

  /*
   * 选中的那一格。用两圈 box-shadow 而不是 outline：中间垫一圈面板底色，蓝环才
   * 不会贴着颜色本身，浅色的格子也看得出来。
   */
  '.scratchColourPickerSwatchOn {',
    'box-shadow: 0 0 0 2px var(--theme-color-300, #2e3644),',
        '0 0 0 3.5px var(--theme-brand-color, #2d8cff);',
  '}',

  '.scratchMatrixButtonDiv {',
    'width: 50%;',
    'text-align: center;',
    'float: left;',
  '}',

  '.blocklyColorSelector {',
    'position: fixed;',
    'z-index: 999999;',
    'width: 234px;',
    'padding: 15px 18px 18px;',
    'background: var(--theme-color-300);',
    'border: 1px solid var(--theme-color-200);',
    'box-shadow: 0px 4px 15px 2px rgba(0, 0, 0, 0.2);',
    'border-radius: 8px;',
    'box-sizing: border-box;',
  '}',

  '.blocklyColorSelectorHidden {',
    'visibility: hidden;',
  '}',

  '.blocklyColorSelector h3 {',
    'font-weight: 400;',
    'color: var(--theme-text-primary);',
    'font-size: 14px;',
    'line-height: 20px;',
    'margin: 0px;',
    'margin-bottom: 15px;',
  '}',

  '.blocklyColorOptions {',
    'display: grid;',
    'grid-template-columns: repeat(5, 28px);',
   ' grid-gap: 14px;',
  '}',

  '.blocklyColorOption {',
    'width: 28px;',
    'height: 28px;',
    'border-radius: 28px;',
    'cursor: pointer;',
    'position: relative;',
    'z-index: 2;',
  '}',

  '.blocklyColorOption::before {',
    'content: "";',
    'width: 28px;',
    'height: 28px;',
    'border-radius: 28px;',
    'cursor: pointer;',
    'position: absolute;',
    'background-color: var(--color);',
    'z-index: 2;',
  '}',

  '.blocklyColorOption::after {',
    'content: "";',
    'display: block;',
    'width: 28px;',
    'height: 28px;',
    'background-color: transparent;',
    'border: 1px solid #2d8cff;',
    'position: absolute;',
    'border-radius: 32px;',
    'left: 50%;',
    'top: 50%;',
    'transform: translate(-50%, -50%);',
    'transition: all 0.3s ease;',
    'box-sizing: border-box;',
    'z-index: 1;',
  '}',

  '.blocklyColorOptionCustom::before {',
    'background: conic-gradient(#f44 0deg, #fb0 60deg, #6d4 120deg, #2cd 180deg, #46f 240deg, #d4e 300deg, #f44 360deg);',
  '}',

  '.blocklyColorOptionCustom.blocklyColorOptionSelected::before {',
    'background: var(--color);',
  '}',

  '.blocklyColorSelectorHidden .blocklyColorOption::after {',
    'transition: none;',
  '}',

  '.blocklyColorOption:hover::after, .blocklyColorOptionSelected::after {',
    'width: 34px;',
    'height: 34px;',
  '}',

  '.waitingCreateFrame {',
    'cursor: crosshair;',
  '}',

  '.resizingFrame .blocklyFrame {',
    'cursor: not-allowed;',
  '}',

  '.frameSelected:hover {',
    'cursor: grab;',
  '}',

  '.blocklyFrame.blocklyDragging, .blocklyFrame.blocklyDragging .blocklyFrameForeignObject {',
    'cursor: grabbing;',
  '}',
  
  '.blocklyFrame.blocklyFrameLocked {',
    'pointer-events: none;',
  '}',

  /* 锁住的代码框里的积木：点不到、拖不动，按下去等于按在工作区上。 */
  '.blocklyFrameLockedMember {',
    'pointer-events: none;',
  '}',

  '.blocklyFrame .frameResizeButtons {',
    'visibility: hidden;',
  '}',

  '.frameSelected .frameResizeButtons {',
    'visibility: visible;',
  '}',

  '.frameSelected .blocklyFrameMenuButton, .frameSelected .blocklyFrameLockButton, .blocklyFrameLocked .blocklyFrameLockButton {',
    'display: block;',
  '}',

  '.blocklyFrameForeignObject:hover:not(.draggingBlocks .blocklyFrameForeignObject) .blocklyFrameTitleInput {',
    'color: var(--theme-brand-color, #2D8CFF);',
  '}',

  /*
   * The frame's fill comes from its own --frame-color, so that the resting
   * state and the highlight are two opacities of one colour rather than two
   * values that have to be kept in step.  The stroke counter-scales, like
   * everything else a frame draws, so a frame at 0.3 zoom is outlined with a
   * line you can see rather than a third of one.
   */
  '.blocklyFrameRectangle {',
    'fill: rgba(var(--frame-color, 45, 140, 255), 0.12);',
    'transition: fill 120ms ease-out, stroke 120ms ease-out;',
  '}',

  '.blocklyFrameHighlight .blocklyFrameRectangle {',
    'fill: rgba(var(--frame-color, 45, 140, 255), 0.22) !important;',
    'stroke: rgb(var(--frame-color, 45, 140, 255)) !important;',
    'stroke-width: calc(2px / var(--scale, 1)) !important;',
  '}',

  '.blocklyFrameHighlight .blocklyFrameTitleInput {',
    'color: rgb(var(--frame-color, 45, 140, 255)) !important;',
  '}',

  '.blocklyFrameActionButton {',
    'cursor: pointer;',
    'transition: background-color 120ms ease-out, transform 160ms ease-out;',
    'flex-shrink: 0;',
    'width: 24px;',
    'height: 24px;',
    'border-radius: 4px;',
    'background-repeat: no-repeat;',
  '}',

  '.blocklyFrameActionButton:first-child {',
    'margin-left: 0;',
  '}',

  '.blocklyFrameActionButton:last-child {',
    'margin-right: 0;',
  '}',

  '.blocklyFrameActionButton:hover {',
    'background-color: var(--theme-color-300);',
  '}',

  '.blocklyFrameMenuButton {',
    'display: none;',
    'margin-left: 8px;',
  '}',

  '.blocklyFrameLockButton {',
    'display: none;',
    'margin-left: auto;',
    'pointer-events: auto !important;',
  '}',

  /*
   * 三个按钮都用蒙版画、颜色取框的颜色：原来是几张写死 #2D8CFF 的 svg，换了框的颜色它们还是蓝的。
   * 蒙版用内联的 data 地址：积木脚本从别的域名加载时，蒙版图片要过跨域检查，外部文件会整个不画。
   */
  '.blocklyFrameMenuButton::before, .blocklyFrameLockButton::before {',
    "content: '';",
    'display: block;',
    'width: 100%;',
    'height: 100%;',
    'background-color: rgb(var(--frame-color, 45, 140, 255));',
  '}',

  '.blocklyFrameMenuButton::before {',
    '-webkit-mask: url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27%3E%3Cpath d=%27M6.17 10.51a1.48 1.48 0 1 0 0 2.96 1.48 1.48 0 0 0 0-2.96ZM12 10.51a1.48 1.48 0 1 0 0 2.96 1.48 1.48 0 0 0 0-2.96ZM17.83 10.51a1.48 1.48 0 1 0 0 2.96 1.48 1.48 0 0 0 0-2.96Z%27/%3E%3C/svg%3E") center / contain no-repeat;',
    'mask: url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27%3E%3Cpath d=%27M6.17 10.51a1.48 1.48 0 1 0 0 2.96 1.48 1.48 0 0 0 0-2.96ZM12 10.51a1.48 1.48 0 1 0 0 2.96 1.48 1.48 0 0 0 0-2.96ZM17.83 10.51a1.48 1.48 0 1 0 0 2.96 1.48 1.48 0 0 0 0-2.96Z%27/%3E%3C/svg%3E") center / contain no-repeat;',
  '}',

  '.blocklyFrameLockButton::before {',
    '-webkit-mask: url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.3%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27%3E%3Cpath d=%27M14.2075 13.8951V15.6193M11.4905 19.4988H16.9245C18.351 19.4988 19.0643 19.4988 19.6092 19.2169C20.0885 18.9689 20.4781 18.5733 20.7223 18.0866C21 17.5334 21 16.8091 21 15.3607V14.1537C21 12.7053 21 11.981 20.7223 11.4278C20.4781 10.9411 20.0885 10.5455 19.6092 10.2975C19.0643 10.0156 18.351 10.0156 16.9245 10.0156H11.4905C10.064 10.0156 9.35069 10.0156 8.80582 10.2975C8.32654 10.5455 7.93687 10.9411 7.69266 11.4278C7.41504 11.981 7.41504 12.7053 7.41504 14.1537V15.3607C7.41504 16.8091 7.41504 17.5334 7.69266 18.0866C7.93687 18.5733 8.32654 18.9689 8.80582 19.2169C9.35069 19.4988 10.064 19.4988 11.4905 19.4988Z%27/%3E%3Cpath d=%27M3.00018 7.08631C3.65528 5.56392 5.15139 4.5 6.89222 4.5C9.23683 4.5 11.1375 6.42989 11.1375 8.81052V9.67263%27/%3E%3C/svg%3E") center / contain no-repeat;',
    'mask: url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.3%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27%3E%3Cpath d=%27M14.2075 13.8951V15.6193M11.4905 19.4988H16.9245C18.351 19.4988 19.0643 19.4988 19.6092 19.2169C20.0885 18.9689 20.4781 18.5733 20.7223 18.0866C21 17.5334 21 16.8091 21 15.3607V14.1537C21 12.7053 21 11.981 20.7223 11.4278C20.4781 10.9411 20.0885 10.5455 19.6092 10.2975C19.0643 10.0156 18.351 10.0156 16.9245 10.0156H11.4905C10.064 10.0156 9.35069 10.0156 8.80582 10.2975C8.32654 10.5455 7.93687 10.9411 7.69266 11.4278C7.41504 11.981 7.41504 12.7053 7.41504 14.1537V15.3607C7.41504 16.8091 7.41504 17.5334 7.69266 18.0866C7.93687 18.5733 8.32654 18.9689 8.80582 19.2169C9.35069 19.4988 10.064 19.4988 11.4905 19.4988Z%27/%3E%3Cpath d=%27M3.00018 7.08631C3.65528 5.56392 5.15139 4.5 6.89222 4.5C9.23683 4.5 11.1375 6.42989 11.1375 8.81052V9.67263%27/%3E%3C/svg%3E") center / contain no-repeat;',
  '}',

  '.blocklyFrameLocked .blocklyFrameLockButton::before {',
    '-webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.3%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27%3E%3Cpath d=%27M16.0625 10.3333V8.66667C16.0625 6.36548 14.2437 4.5 12 4.5C9.75634 4.5 7.9375 6.36548 7.9375 8.66667V10.3333M12 14.0833V15.75M9.4 19.5H14.6C15.9651 19.5 16.6477 19.5 17.1691 19.2275C17.6277 18.9878 18.0006 18.6054 18.2343 18.135C18.5 17.6002 18.5 16.9001 18.5 15.5V14.3333C18.5 12.9332 18.5 12.2331 18.2343 11.6984C18.0006 11.228 17.6277 10.8455 17.1691 10.6058C16.6477 10.3333 15.9651 10.3333 14.6 10.3333H9.4C8.03487 10.3333 7.35231 10.3333 6.8309 10.6058C6.37225 10.8455 5.99936 11.228 5.76567 11.6984C5.5 12.2331 5.5 12.9332 5.5 14.3333V15.5C5.5 16.9001 5.5 17.6002 5.76567 18.135C5.99936 18.6054 6.37225 18.9878 6.8309 19.2275C7.35231 19.5 8.03487 19.5 9.4 19.5Z%27/%3E%3C/svg%3E");',
    'mask-image: url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%271.3%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27%3E%3Cpath d=%27M16.0625 10.3333V8.66667C16.0625 6.36548 14.2437 4.5 12 4.5C9.75634 4.5 7.9375 6.36548 7.9375 8.66667V10.3333M12 14.0833V15.75M9.4 19.5H14.6C15.9651 19.5 16.6477 19.5 17.1691 19.2275C17.6277 18.9878 18.0006 18.6054 18.2343 18.135C18.5 17.6002 18.5 16.9001 18.5 15.5V14.3333C18.5 12.9332 18.5 12.2331 18.2343 11.6984C18.0006 11.228 17.6277 10.8455 17.1691 10.6058C16.6477 10.3333 15.9651 10.3333 14.6 10.3333H9.4C8.03487 10.3333 7.35231 10.3333 6.8309 10.6058C6.37225 10.8455 5.99936 11.228 5.76567 11.6984C5.5 12.2331 5.5 12.9332 5.5 14.3333V15.5C5.5 16.9001 5.5 17.6002 5.76567 18.135C5.99936 18.6054 6.37225 18.9878 6.8309 19.2275C7.35231 19.5 8.03487 19.5 9.4 19.5Z%27/%3E%3C/svg%3E");',
  '}',


  '.blocklyFrameCollapseButton::before {',
    "content: '';",
    'display: block;',
    'width: 100%;',
    'height: 100%;',
    'background-color: rgb(var(--frame-color, 45, 140, 255));',
    '-webkit-mask: url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27%3E%3Cpath d=%27M16.6781 10.6536L13.2041 14.6239L13.2041 14.6239C12.7884 15.099 12.5805 15.3366 12.3342 15.4239C12.118 15.5006 11.882 15.5006 11.6658 15.4239C11.4195 15.3366 11.2116 15.099 10.7959 14.6239L7.32191 10.6536C6.58443 9.81078 6.2157 9.38937 6.20428 9.03194C6.19435 8.72136 6.32937 8.42382 6.56963 8.22678C6.84615 8 7.40611 8 8.52603 8L15.474 8C16.5939 8 17.1538 8 17.4304 8.22678C17.6706 8.42382 17.8056 8.72136 17.7957 9.03194C17.7843 9.38937 17.4156 9.81078 16.6781 10.6536L16.6781 10.6536Z%27/%3E%3C/svg%3E") center / contain no-repeat;',
    'mask: url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27%3E%3Cpath d=%27M16.6781 10.6536L13.2041 14.6239L13.2041 14.6239C12.7884 15.099 12.5805 15.3366 12.3342 15.4239C12.118 15.5006 11.882 15.5006 11.6658 15.4239C11.4195 15.3366 11.2116 15.099 10.7959 14.6239L7.32191 10.6536C6.58443 9.81078 6.2157 9.38937 6.20428 9.03194C6.19435 8.72136 6.32937 8.42382 6.56963 8.22678C6.84615 8 7.40611 8 8.52603 8L15.474 8C16.5939 8 17.1538 8 17.4304 8.22678C17.6706 8.42382 17.8056 8.72136 17.7957 9.03194C17.7843 9.38937 17.4156 9.81078 16.6781 10.6536L16.6781 10.6536Z%27/%3E%3C/svg%3E") center / contain no-repeat;',
  '}',

  '.blocklyFrameCollapsed .blocklyFrameCollapseButton::before {',
    '-webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27%3E%3Cpath d=%27M11.6536 7.32191L15.6239 10.7959L15.6239 10.7959C16.099 11.2116 16.3366 11.4195 16.4239 11.6658C16.5006 11.882 16.5006 12.118 16.4239 12.3342C16.3366 12.5805 16.099 12.7884 15.6239 13.2041L11.6536 16.6781C10.8108 17.4156 10.3894 17.7843 10.0319 17.7957C9.72136 17.8056 9.42382 17.6706 9.22678 17.4304C9 17.1538 9 16.5939 9 15.474L9 8.52603C9 7.40611 9 6.84615 9.22678 6.56963C9.42382 6.32937 9.72136 6.19436 10.0319 6.20428C10.3894 6.2157 10.8108 6.58443 11.6536 7.3219L11.6536 7.32191Z%27/%3E%3C/svg%3E");',
    'mask-image: url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27%3E%3Cpath d=%27M11.6536 7.32191L15.6239 10.7959L15.6239 10.7959C16.099 11.2116 16.3366 11.4195 16.4239 11.6658C16.5006 11.882 16.5006 12.118 16.4239 12.3342C16.3366 12.5805 16.099 12.7884 15.6239 13.2041L11.6536 16.6781C10.8108 17.4156 10.3894 17.7843 10.0319 17.7957C9.72136 17.8056 9.42382 17.6706 9.22678 17.4304C9 17.1538 9 16.5939 9 15.474L9 8.52603C9 7.40611 9 6.84615 9.22678 6.56963C9.42382 6.32937 9.72136 6.19436 10.0319 6.20428C10.3894 6.2157 10.8108 6.58443 11.6536 7.3219L11.6536 7.32191Z%27/%3E%3C/svg%3E");',
  '}',

  '@media (prefers-reduced-motion: reduce) {',
    '.blocklyFrameRectangle, .collapsedContent, .blocklyFrameActionButton {',
      'transition: none;',
    '}',
  '}',

  '.blocklyFrameCollapsed .blocklyFrameCollapsedContent {',
    'display: block;',
  '}',

  '.blocklyFrameCollapsedContent {',
    'display: none;',
  '}',

  '.blocklyFrameForeignObject {',
    'transform: scale(calc(1 / var(--scale, 1)));',
    'transform-origin: 4px 28px;',
    'width: calc(var(--frame-title-width) * var(--scale, 1));',
  '}',

  '.blocklyFrameForeignObjectBody {',
    'background: transparent !important;',
    'display: flex;',
  '}',

  /*
   * The collapsed bar.
   *
   * It used to be the frame's colour painted solid across the frame's whole
   * width, 60 units tall, with dark text on top: on a dark canvas that is a
   * bright slab with no relation to anything around it, and it took up more
   * room than the scripts it was standing in for.  It is now a thin strip in
   * the same tint as the frame's own fill, with the colour surviving as a
   * dot, and the text in the same grey as the frame's title directly above
   * it -- so the collapsed frame reads as one small card rather than a
   * button demanding to be pressed.
   */
  '.collapsedContent {',
    'flex: 1;',
    'display: flex;',
    'align-items: center;',
    'gap: 7px;',
    'height: 100%;',
    'box-sizing: border-box;',
    'padding: 0 10px;',
    'border-radius: 5px;',
    'border: 1px solid rgba(var(--frame-color, 45, 140, 255), 0.6);',
    'background: rgba(var(--frame-color, 45, 140, 255), 0.18);',
    'color: var(--theme-color-g400, #9CA3AF);',
    'font-family: "PingFang SC", sans-serif;',
    'font-size: 12px;',
    'font-weight: 400;',
    'white-space: nowrap;',
    'overflow: hidden;',
    'transition: background-color 120ms ease-out, border-color 120ms ease-out;',
  '}',

  '.collapsedContentDot {',
    'flex: none;',
    'width: 6px;',
    'height: 6px;',
    'border-radius: 50%;',
    'background: rgb(var(--frame-color, 45, 140, 255));',
  '}',

  '.collapsedContentText {',
    'overflow: hidden;',
    'text-overflow: ellipsis;',
  '}',

  /* 折叠条是可以点开的，所以它要认得出自己被指着。 */
  '.blocklyFrameCollapsed .blocklyFrameCollapsedContent:hover .collapsedContent {',
    'background: rgba(var(--frame-color, 45, 140, 255), 0.26);',
    'border-color: rgba(var(--frame-color, 45, 140, 255), 0.7);',
  '}',

  '.blocklyFrameForeignObjectBodyMini {',
    'position: relative;',
  '}',

  '.blocklyFrameForeignObjectBodyMini .blocklyFrameForeignObjectHeader > div:not(:nth-child(2)) {',
    'display: none;',
  '}',

  '.blocklyFrameForeignObjectBodyMini .blocklyFrameForeignObjectHeader .blocklyFrameTitleWrapper {',
    'position: absolute;',
    'width: 100%;',
  '}',

  '.blocklyFrameTitleWrapper {',
    'flex: 1;',
    'display: flex;',
    'align-items: center;',
    'line-height: 20px;',
    'height: 24px;',
    'min-width: 25px;',
    'margin: 0 8px 0 0;',
    'padding: 0px 2px;',
    'overflow: hidden;',
    /* font family is very important */
    'font-family: "PingFang SC", sans-serif;',
    'font-size: 12px;',
    'box-sizing: border-box;',
    'border: 1px solid transparent;',
  '}',

  '.blocklyFrameInputWrapper {',
    'font-size: inherit;',
    'font-family: inherit;',
    'max-width: 100%;',
    'cursor: pointer;',
  '}',

  '.blocklyFrameTitleInput {',
    'display: inline;',
    'font-size: inherit;',
    'font-family: inherit;',
    'line-height: inherit;',
    'max-width: calc(100% - 8px);',
    'color: var(--theme-color-g400, #9CA3AF);',
    'border: 1px solid transparent;',
    'outline: 0;',
    'padding: 0;',
    'margin: 0;',
    'overflow: hidden;',
    'text-overflow: ellipsis;',
    'white-space: nowrap;',
    'background-color: transparent;',
    'pointer-events: none;',
    'box-sizing: content-box;',
  '}',

  '.blocklyFrame .blocklyFrameTitleInput:focus {',
    'color: #000000 !important;',
    'background-color: white;',
    'border-color: var(--theme-brand-color);',
  '}',

  '.frameResizeHandleTopOrBottom {',
    'cursor: ns-resize;',
  '}',

  '.frameResizeHandleLeftOrRight {',
    'cursor: ew-resize;',
  '}',

  '.blocklyResizeButtonNW,.blocklyResizeButtonSE{',
    'cursor: nwse-resize;',
  '}',

  '.blocklyResizeButtonNE,.blocklyResizeButtonSW{',
    'cursor: nesw-resize;',
  '}',

  '.blocklyResizeButtonNE,.blocklyResizeButtonSE,.blocklyResizeButtonSW,.blocklyResizeButtonNW{',
    'width: calc(8px / var(--scale, 1));',
    'height: calc(8px / var(--scale, 1));',
    'transform: translate(calc(4px - 4px / var(--scale, 1)),calc(4px - 4px / var(--scale, 1)));',
    'stroke-width: calc(1px / var(--scale, 1));',
  '}',

  '.scratchNotePickerKeyLabel {',
    'font-family: var(--blockly-font, "Helvetica Neue", Helvetica, sans-serif);',
    'font-size: 12px;',
    'fill: var(--blockly-text, $colour_text);',
    'pointer-events: none;',
  '}',

  /* Copied from: goog/css/menu.css */
  /*
   * Copyright 2009 The Closure Library Authors. All Rights Reserved.
   *
   * Use of this source code is governed by the Apache License, Version 2.0.
   * See the COPYING file for details.
   */

  /**
   * Standard styling for menus created by goog.ui.MenuRenderer.
   *
   * @author attila@google.com (Attila Bodis)
   */

  '.blocklyWidgetDiv .goog-menu {',
    'cursor: default;',
    'font-size: 14px;',
    'background-color: var(--theme-color-300);',
    'border: 1px solid var(--theme-color-200);',
    'border-radius: 12px;',
    'box-shadow: 0px 4px 15px 2px rgba(0, 0, 0, 0.2);',
    'transition: opacity 0.2s ease;',
    'padding: 8px 0px;',
    'min-width: 208px;',
    'outline: none;',
    'position: absolute;',
    'overflow-y: auto;',
    'overflow-x: hidden;',
    'box-sizing: content-box;',
    'z-index: 20000;',  /* Arbitrary, but some apps depend on it... */
  '}',

  '.blocklyDropDownDiv .goog-menu {',
    'cursor: default;',
    'font: normal 13px "Helvetica Neue", Helvetica, sans-serif;',
    'outline: none;',
    'z-index: 20000;',  /* Arbitrary, but some apps depend on it... */
  '}',

  /* Copied from: goog/css/menuitem.css */
  /*
   * Copyright 2009 The Closure Library Authors. All Rights Reserved.
   *
   * Use of this source code is governed by the Apache License, Version 2.0.
   * See the COPYING file for details.
   */

  /**
   * Standard styling for menus created by goog.ui.MenuItemRenderer.
   *
   * @author attila@google.com (Attila Bodis)
   */

  /**
   * State: resting.
   *
   * NOTE(mleibman,chrishenry):
   * The RTL support in Closure is provided via two mechanisms -- "rtl" CSS
   * classes and BiDi flipping done by the CSS compiler.  Closure supports RTL
   * with or without the use of the CSS compiler.  In order for them not
   * to conflict with each other, the "rtl" CSS classes need to have the #noflip
   * annotation.  The non-rtl counterparts should ideally have them as well, but,
   * since .goog-menuitem existed without .goog-menuitem-rtl for so long before
   * being added, there is a risk of people having templates where they are not
   * rendering the .goog-menuitem-rtl class when in RTL and instead rely solely
   * on the BiDi flipping by the CSS compiler.  That's why we're not adding the
   * #noflip to .goog-menuitem.
   */
  '.blocklyWidgetDiv .goog-menuitem {',
    'color: var(--theme-text-primary);',
    'line-height: 20px;',
    'list-style: none;',
    'margin: 0;',
    'padding: 8px 16px;',
    'white-space: nowrap;',
  '}',

  '.blocklyDropDownDiv .goog-menuitem {',
    'color: var(--blk-menu-text, #fff);',
    'font: normal 13px "Helvetica Neue", Helvetica, sans-serif;',
    'font-weight: bold;',
    'list-style: none;',
    'margin: 0;',
    'min-height: 24px;',
    'padding: 4px 4px 4px 28px;',
    'white-space: nowrap;',
  '}',

  '.inputBlocklyDropdownMenu .goog-menuitem {',
    'padding: 4px;',
  '}',

  /* 变量下拉里的分类小标题和它底下那几项（FieldVariable.groupedOptions_） */
  '.blocklyDropDownDiv .goog-menuitem.blocklyDropdownHeader {',
    'min-height: 0;',
    'padding: 8px 12px 2px 16px;',
    'font-size: 11px;',
    'font-weight: normal;',
    'opacity: 0.65;',
    'cursor: default;',
  '}',
  /* 标题行是 disabled 的菜单项，要压过下面「禁用项一律灰字」那条 */
  '.blocklyDropDownDiv .goog-menuitem-disabled.blocklyDropdownHeader .goog-menuitem-content {',
    'color: inherit;',
  '}',
  '.blocklyDropDownDiv .goog-menuitem.blocklyDropdownIndented {',
    'padding-left: 36px;',
  '}',
  '.blocklyDropDownDiv .goog-menuitem.blocklyDropdownIndented .goog-menuitem-checkbox {',
    'left: 14px;',
  '}',

  /* BiDi override for the resting state. */
  /* #noflip */
  '.blocklyWidgetDiv .goog-menuitem.goog-menuitem-rtl, ',
  '.blocklyDropDownDiv .goog-menuitem.goog-menuitem-rtl {',
     /* Flip left/right padding for BiDi. */
    'padding-left: 7em;',
    'padding-right: 28px;',
  '}',

  '.goog-menu-separator.goog-menuitem {',
    'border-top: 1px solid var(--theme-color-200, #3E495B);',
    'margin-top: 4px',
  '}',

  /* 展开着子菜单的那一行：指针挪进子菜单后仍保持高亮，看得出子菜单是谁的。 */
  '.blocklyWidgetDiv .goog-menuitem.blocklyContextMenuParentOpen {',
    'color: white;',
    'background-color: var(--theme-brand-color);',
  '}',
  '.blocklyWidgetDiv .blocklyContextMenuParentOpen .keyboard-shortcuts {',
    'color: white;',
  '}',
  '.blocklyWidgetDiv .goog-menu.blocklyContextSubmenu {',
    'min-width: 160px;',
  '}',

  '.goog-menuitem-disabled .keyboard-shortcuts-item > span:first-child {',
    'color: var(--theme-color-g500) !important;',
  '}',
  
  /* If a menu doesn't have checkable items or items with icons, remove padding. */
  '.blocklyWidgetDiv .goog-menu-nocheckbox .goog-menuitem,',
  '.blocklyWidgetDiv .goog-menu-noicon .goog-menuitem, ',
  '.blocklyDropDownDiv .goog-menu-nocheckbox .goog-menuitem,',
  '.blocklyDropDownDiv .goog-menu-noicon .goog-menuitem { ',
    'padding-left: 12px;',
  '}',

  /*
   * If a menu doesn't have items with shortcuts, leave just enough room for
   * submenu arrows, if they are rendered.
   */
  '.blocklyWidgetDiv .goog-menu-noaccel .goog-menuitem, ',
  '.blocklyDropDownDiv .goog-menu-noaccel .goog-menuitem {',
    'padding-right: 20px;',
  '}',

  '.blocklyWidgetDiv .goog-menuitem-content ',
  '.blocklyDropDownDiv .goog-menuitem-content {',
    'color: #000;',
    'font: normal 13px "Helvetica Neue", Helvetica, sans-serif;',
  '}',

  /* State: disabled. */
  '.blocklyWidgetDiv .goog-menuitem-disabled .goog-menuitem-accel,',
  '.blocklyWidgetDiv .goog-menuitem-disabled .goog-menuitem-content, ',
  '.blocklyDropDownDiv .goog-menuitem-disabled .goog-menuitem-accel,',
  '.blocklyDropDownDiv .goog-menuitem-disabled .goog-menuitem-content {',
    'color: var(--theme-color-g500)',
  '}',

  '.blocklyWidgetDiv .goog-menuitem-disabled .goog-menuitem-icon, ',
  '.blocklyDropDownDiv .goog-menuitem-disabled .goog-menuitem-icon {',
    'opacity: 0.3;',
    '-moz-opacity: 0.3;',
    'filter: alpha(opacity=30);',
  '}',

  /* State: hover. */
  '.blocklyWidgetDiv .goog-menuitem-highlight,',
  '.blocklyWidgetDiv .goog-menuitem-hover {',
    'color: white;',
    'cursor: pointer;',
    'background-color: var(--theme-brand-color);',
  '}',

  '.blocklyWidgetDiv .goog-menuitem-highlight .keyboard-shortcuts,',
  '.blocklyWidgetDiv .goog-menuitem-hover .keyboard-shortcuts{',
    'color: white;',
  '}',

  '.blocklyDropDownDiv .goog-menuitem-highlight,',
  '.blocklyDropDownDiv .goog-menuitem-hover {',
    'background-color: rgba(0, 0, 0, 0.2);',
  '}',

  /* State: selected/checked. */
  '.blocklyWidgetDiv .goog-menuitem-checkbox,',
  '.blocklyWidgetDiv .goog-menuitem-icon, ',
  '.blocklyDropDownDiv .goog-menuitem-checkbox,',
  '.blocklyDropDownDiv .goog-menuitem-icon {',
    'background-repeat: no-repeat;',
    'height: 16px;',
    'left: 6px;',
    'position: absolute;',
    'right: auto;',
    'vertical-align: middle;',
    'width: 16px;',
  '}',

  '.blocklyWidgetDiv .goog-option-selected .goog-menuitem-checkbox,',
  '.blocklyWidgetDiv .goog-option-selected .goog-menuitem-icon,',
  '.blocklyDropDownDiv .goog-option-selected .goog-menuitem-checkbox,',
  '.blocklyDropDownDiv .goog-option-selected .goog-menuitem-icon {',
     /* Client apps may override the URL at which they serve the sprite. */
    'background: url(<<<PATH>>>/sprites.png) no-repeat -48px -16px !important;',
    'position: static;', /* Scroll with the menu. */
    'float: left;',
    'margin-left: -24px;',
  '}',

  /* BiDi override for the selected/checked state. */
  /* #noflip */
  '.blocklyWidgetDiv .goog-menuitem-rtl .goog-menuitem-checkbox,',
  '.blocklyWidgetDiv .goog-menuitem-rtl .goog-menuitem-icon,',
  '.blocklyDropDownDiv .goog-menuitem-rtl .goog-menuitem-checkbox,',
  '.blocklyDropDownDiv .goog-menuitem-rtl .goog-menuitem-icon {',
     /* Flip left/right positioning. */
     'float: right;',
     'margin-right: -24px;',
  '}',

  /* Keyboard shortcut ("accelerator") style. */
  '.blocklyWidgetDiv .goog-menuitem-accel, ',
  '.blocklyDropDownDiv .goog-menuitem-accel {',
    'color: #999;',
     /* Keyboard shortcuts are untranslated; always left-to-right. */
     /* #noflip */
    'direction: ltr;',
    'left: auto;',
    'padding: 0 6px;',
    'position: absolute;',
    'right: 0;',
    'text-align: right;',
  '}',

  /* BiDi override for shortcut style. */
  /* #noflip */
  '.blocklyWidgetDiv .goog-menuitem-rtl .goog-menuitem-accel, ',
  '.blocklyDropDownDiv .goog-menuitem-rtl .goog-menuitem-accel {',
     /* Flip left/right positioning and text alignment. */
    'left: 0;',
    'right: auto;',
    'text-align: left;',
  '}',

  /* Mnemonic styles. */
  '.blocklyWidgetDiv .goog-menuitem-mnemonic-hint, ',
  '.blocklyDropDownDiv .goog-menuitem-mnemonic-hint {',
    'text-decoration: underline;',
  '}',

  '.blocklyWidgetDiv .goog-menuitem-mnemonic-separator, ',
  '.blocklyDropDownDiv .goog-menuitem-mnemonic-separator {',
    'color: #999;',
    'font-size: 12px;',
    'padding-left: 4px;',
  '}',

  /* Copied from: goog/css/menuseparator.css */
  /*
   * Copyright 2009 The Closure Library Authors. All Rights Reserved.
   *
   * Use of this source code is governed by the Apache License, Version 2.0.
   * See the COPYING file for details.
   */

  /**
   * Standard styling for menus created by goog.ui.MenuSeparatorRenderer.
   *
   * @author attila@google.com (Attila Bodis)
   */

  '.blocklyWidgetDiv .goog-menuseparator, ',
  '.blocklyDropDownDiv .goog-menuseparator {',
    'border-top: 1px solid #ccc;',
    'margin: 4px 0;',
    'padding: 0;',
  '}',

  '.blocklyFlyoutCheckbox {',
    'fill: white;',
    'stroke: #c8c8c8;',
  '}',

  '.checked > .blocklyFlyoutCheckbox {',
    'fill: ' + Blockly.Colours.motion.primary + ';',
    'stroke: ' + Blockly.Colours.motion.tertiary + ';',
  '}',

  '.disabled .blocklyTouchTargetBackground {',
    'cursor: not-allowed;',
  '}',

  '.blocklyFlyoutCheckboxPath {',
    'fill: transparent;',
    'stroke: white;',
    'stroke-width: 3;',
    'stroke-linecap: round;',
    'stroke-linejoin: round;',
  '}',

  '.toolboxHeader {',
    'flex-shrink: 0;',
    'position: relative;',
    'padding: 2px;',
    'border-bottom: 1px solid var(--theme-color-350);',
  '}',

  '.toolboxBody {',
    'position: relative;',
    'display: flex;',
    'height: calc(100% - 29px);',
    'flex: 1;',
    'cursor: auto;',
    'overflow: hidden;',
    'border-radius: 0 0 8px 8px;',
  '}',

  /* 从代码区拖来的积木悬在积木栏上：积木栏蒙一层毛玻璃，中间一只垃圾桶，表示「松手就删」。
     模糊跟着宿主主题的倍数走（--g-blur，关掉时是 0），另铺一层很淡的面板色，模糊关了
     也看得出这块变了。垃圾桶单独一层用遮罩上色（--g-text）：原图是白的，浅色主题下
     落在空白处就看不见了。 */
  '.dragStartInWorkspace .toolboxBody:hover::after {',
    'content: "";',
    'position: absolute;',
    'width: 100%;',
    'height: 100%;',
    '-webkit-backdrop-filter: blur(calc(10px * var(--g-blur, 1)));',
    'backdrop-filter: blur(calc(10px * var(--g-blur, 1)));',
    'background-color: color-mix(in srgb, var(--g-panel, transparent) 30%, transparent);',
    'pointer-events: none;',
    'z-index: 21;',
    'border-radius: 0 0 8px 8px;',
  '}',
  '.dragStartInWorkspace .toolboxBody:hover::before {',
    'content: "";',
    'position: absolute;',
    'width: 100%;',
    'height: 100%;',
    'background-color: var(--g-text, #fff);',
    '-webkit-mask: url("<<<PATH>>>/trash-can-open.svg") center / 54px no-repeat;',
    'mask: url("<<<PATH>>>/trash-can-open.svg") center / 54px no-repeat;',
    'pointer-events: none;',
    'z-index: 22;',
  '}',

  '.toolboxSwitchButton {',
    'width: 24px;',
    'height: 24px;',
    'cursor: pointer;',
    'background-image: url("<<<PATH>>>/chevron-right-double.svg");',
    'background-repeat: no-repeat;',
    'background-position: center center;',
    'background-size: contain;',
  '}',

  '.scratchCategoryMenu {',
    'flex-shrink: 0;',
    '-ms-flex-negative: 0;',
    'overflow-x: visible;',
    'overflow-y: auto;',
    /* 68 including its border, which is what NO_FLYOUT_WIDTH means when the
       flyout works out how much room is left beside it. */
    'box-sizing: border-box;',
    'width: 68px;',
    'height: 100%;',
    'color: var(--blockly-toolbox-text, $colour_toolboxText);',
    /* 图标下面那行字。11px 看着偏大，10px 舒服些。写 px 不写 rem：嵌在别的网站里时根字号是宿主定的。 */
    'font-size: 10px;',
    'user-select: none;',
    'border-right: 1px solid var(--theme-color-200);',
    '-webkit-user-select: none;',
    '-moz-user-select: none;',
    '-ms-user-select: none;',
  '}',

  '.scratchCategoryMenu::-webkit-scrollbar {',
    ' display: none;',
  '}',

  '.scratchCategoryMenuHorizontal {',
    'width: 100%;',
    'height: 50px;',
    'background: var(--blockly-toolbox, $colour_toolbox);',
    'color: var(--blockly-toolbox-text, $colour_toolboxText);',
    'font-size: .7em;',
    'user-select: none;',
    '-webkit-user-select: none;',
    '-moz-user-select: none;',
    '-ms-user-select: none;',
  '}',

  '.scratchCategoryMenuHorizontal .scratchCategoryMenuRow {',
    'float: left;',
    'margin: 3px;',
  '}',

  '.scratchCategoryMenuRow {',
  '}',

  '.scratchCategoryMenuItem {',
    'padding: 10px 0px;',
    'cursor: pointer;',
    'text-align: center;',
    'position: relative;',
  '}',

  '.scratchCategoryMenuItem:hover {',
    'background: var(--theme-color-200);',
  '}',

  '.scratchCategoryMenuItem::after {',
    'content: "";',
    'position: absolute;',
    'right: 0;',
    'top: 50%;',
    'width: 4px;',
    'height: 24px;',
    'transform: translateY(-50%);',
    'background-color: var(--secondaryColour);',
  '}',

  '.scratchCategoryMenuHorizontal .scratchCategoryMenuItem {',
    'padding: 6px 5px;',
  '}',

  '.scratchCategoryMenuItem.categorySelected {',
    'background: var(--theme-color-b200);',
  '}',

  '.scratchCategoryItemBubble {',
    'width: 20px;',
    'height: 20px;',
    'border: 1px solid;',
    'border-radius: 100%;',
    'margin: 0 auto 2px;',
  '}',

  '.scratchCategoryItemIcon {',
    'width: 20px;',
    'height: 20px;',
    'margin: 0 auto 2px;',
    'background-size: 100%;',
  '}',

  '[theme="dark"] .blocklyZoom {',
    'filter: invert(90%);',
  '}',

  '[theme="light"] .scratchCategoryBuiltin .scratchCategoryItemIcon {',
    'filter: invert(90%);',
  '}',

  '.scratchCategoryMenuItemLabel {',
    'font-size: 14px;',
    'line-height: 20px;',
    'color: var(--theme-text-primary);',
  '}',

  /*
   * The palette, mirrored: category strip on the right, blocks on the left.
   *
   * For a palette panel docked down the right-hand side of the editor.  The
   * strip belongs against the outer edge and the blocks against the work, or
   * every block has to be dragged across its own category strip to get out.
   *
   * All of it is the same DOM in a different order -- see
   * Blockly.Toolbox.setPaletteLayout.
   */
  /*
   * The flyout's scrollbar goes where it is told, not where the flex line
   * happens to leave it.
   *
   * It is an `<svg>` sitting in the toolbox body beside the strip and the
   * flyout, and Blockly places it with a transform measured from the body's
   * top-left.  Left to flow, its starting point is wherever the flex line puts
   * it -- which in `row-reverse` is the far end, so the transform then carried
   * it off the outer edge of the panel entirely, and in grid mode it began at
   * the top of the category strip rather than at the top of the flyout.
   * Pinned to the corner, the transform means what it says.
   */
  '.blocklyToolboxDiv.paletteMode .blocklyFlyoutScrollbar {',
    'position: absolute;',
    'left: 0;',
    'top: 0;',
  '}',

  '.blocklyToolboxDiv.paletteRight .toolboxBody {',
    'flex-direction: row-reverse;',
  '}',

  '.blocklyToolboxDiv.paletteRight .scratchCategoryMenu {',
    'border-right: none;',
    'border-left: 1px solid var(--theme-color-200);',
  '}',

  /* The colour bar marks the side the blocks are on, so it moves too. */
  '.blocklyToolboxDiv.paletteRight .scratchCategoryMenuItem::after {',
    'right: auto;',
    'left: 0;',
  '}',

  '.blocklyToolboxDiv.paletteRight .toolboxHeader {',
    'display: flex;',
    'justify-content: flex-end;',
  '}',

  '.blocklyToolboxDiv.paletteRight .toolboxSwitchButton {',
    'transform: rotate(180deg);',
  '}',

  '.blocklyToolboxDiv.paletteRight.collapsed .toolboxSwitchButton {',
    'transform: none;',
  '}',

  /*
   * The palette as a grid: categories across the top, blocks in columns.
   *
   * For a palette that is wide and short -- along the bottom of the editor, or
   * in a window -- where a single column of blocks wastes almost all of the
   * room and makes the list many screens long.  How many columns the blocks
   * flow into is worked out in VerticalFlyout.layout_; this is the strip.
   */
  /*
   * No collapse button, and no bar to put it in.
   *
   * Collapsing means "keep only the category strip", and in grid mode the
   * strip is a row across the top rather than a column down the side -- there
   * is nothing to collapse to.  Making the palette narrower is what a narrow
   * panel already does: the chips wrap and the blocks fall back to fewer
   * columns.  So the bar goes, and the height it was holding goes to blocks;
   * see Toolbox.position, which takes it off MARGIN_TOP.
   */
  '.blocklyToolboxDiv.paletteGrid .toolboxHeader {',
    'display: none;',
  '}',

  /*
   * The panel's own frame is the frame.
   *
   * Every other mode has the toolbox as the outermost thing in the panel, so
   * its border and rounded corners read as the palette's edge.  Grid mode puts
   * a search bar above it, and then that border is a box drawn inside a box --
   * two rounded corners a few pixels apart, in slightly different greys.  The
   * frame moves out to `.toolbox-area.is-palette-grid` instead (panels.css),
   * where it goes round the search bar as well.
   */
  '.blocklyToolboxDiv.paletteGrid {',
    'border: none;',
    'border-radius: 0;',
  '}',

  '.blocklyToolboxDiv.paletteGrid .toolboxBody {',
    'flex-direction: column;',
    'height: 100%;',
    'border-radius: 0;',
  '}',

  '.blocklyToolboxDiv.paletteGrid .scratchCategoryMenu {',
    'width: 100%;',
    'height: auto;',
    /*
     * Three rows of chips at most, and always a whole number of them.
     *
     * A limit that is not a multiple of the row pitch cuts the last row in
     * half, which reads as a rendering fault rather than as "there is more
     * below".  24 tall, 4 apart: 3*24 + 2*4 + 2*5 of padding.
     */
    'max-height: 90px;',
    'display: flex;',
    'flex-wrap: wrap;',
    'align-content: flex-start;',
    'gap: 4px;',
    'padding: 5px 6px;',
    'box-sizing: border-box;',
    'overflow-y: auto;',
    'border-right: none;',
    'border-bottom: 1px solid var(--theme-color-200);',
  '}',

  /* The rows are one category each, which is a column's worth of markup; here
     the categories themselves are the flex items. */
  '.blocklyToolboxDiv.paletteGrid .scratchCategoryMenuRow {',
    'display: contents;',
  '}',

  '.blocklyToolboxDiv.paletteGrid .scratchCategoryMenuItem {',
    'display: flex;',
    'align-items: center;',
    'gap: 5px;',
    'flex: 0 0 auto;',
    'box-sizing: border-box;',
    /* 24 tall exactly, so the strip's max-height can be a whole number of
       rows; see .scratchCategoryMenu above. */
    'height: 24px;',
    'padding: 0 9px 0 3px;',
    'border-radius: 12px;',
    'text-align: left;',
    'border: 1px solid transparent;',
  '}',

  /* A chip says which category it is with its own colour, so the bar that did
     that job down the side of the strip has nothing left to say. */
  '.blocklyToolboxDiv.paletteGrid .scratchCategoryMenuItem::after {',
    'display: none;',
  '}',

  '.blocklyToolboxDiv.paletteGrid .scratchCategoryMenuItem.categorySelected {',
    'background: var(--colour);',
    'border-color: var(--secondaryColour);',
  '}',

  '.blocklyToolboxDiv.paletteGrid .scratchCategoryMenuItem.categorySelected ' +
      '.scratchCategoryMenuItemLabel {',
    'color: #fff;',
  '}',

  '.blocklyToolboxDiv.paletteGrid .scratchCategoryItemIcon,',
  '.blocklyToolboxDiv.paletteGrid .scratchCategoryItemBubble {',
    'width: 18px;',
    'height: 18px;',
    'margin: 0;',
    'flex: 0 0 auto;',
    'background-position: center;',
  '}',

  '.blocklyToolboxDiv.paletteGrid .scratchCategoryMenuItemLabel {',
    'font-size: 12px;',
    'line-height: 18px;',
    'white-space: nowrap;',
  '}',

  /* 分类之间那条竖色条在网格里没意义（每个 chip 自己有颜色），只留标题那一层。 */
  '.blocklyToolboxDiv.paletteGrid .blocklyFlyoutLabel .blocklyFlyoutLabelText {',
    'font-size: 13px;',
  '}',
  ''
];
