# Large-project performance

> 中文版：[PERFORMANCE.zh-CN.md](PERFORMANCE.zh-CN.md)

Editing a project with several thousand blocks was unusable. This records what
the bottlenecks actually were, what changed, how to re-measure, and what is
still slow.

Everything here was measured on one machine at 1707x1160, DPR 1.64 — the
reporter's own display. "Before" means commit `c119038` (v1.6.7), checked out
into a separate worktree and driven by the *same* bench page and the *same*
synthetic mouse and wheel gestures, so the two sides differ only in `core/`.

## Results

### A real project: 19899 blocks in one sprite

| metric                | before    | after     | speedup |
| --------------------- | --------- | --------- | ------- |
| DOM nodes             | 106690    | 3345      | 32x     |
| pan (median frame)    | 139.7 ms  | 16.7 ms   | 8.4x    |
| wheel scroll (median) | 149.8 ms  | 15.1 ms   | 9.9x    |
| wheel zoom (median)   | 1679.1 ms | 17.3 ms   | 97x     |
| drag one block (median) | 16.7 ms | 16.7 ms   | —       |
| load                  | 11.8 s    | 6.8 s     | 1.7x    |

Dragging a single loose block was never slow, at either end.

### Dragging a block into a 27680-unit script and dropping it

| metric                    | before    | after    | speedup |
| ------------------------- | --------- | -------- | ------- |
| frame, median             | 52.9 ms   | 16.7 ms  | 3.2x    |
| frame, average            | 81.3 ms   | 22.7 ms  | 3.6x    |
| frame, p95                | 176.0 ms  | 64.4 ms  | 2.7x    |
| frame, worst              | 1298.3 ms | 193.7 ms | 6.7x    |
| the drop (blocking)       | 1325.6 ms | 266.4 ms | 5.0x    |
| the drop, to next frame   | 4471.6 ms | 330.6 ms | 13.5x   |
| DOM nodes                 | 106695    | 3138     | 34x     |

### 8000 blocks in 134 scripts

| metric                | before   | after   | speedup |
| --------------------- | -------- | ------- | ------- |
| DOM nodes             | 37868    | 3705    | 10x     |
| wheel zoom (median)   | 520.4 ms | 16.7 ms | 31x     |
| pan (median)          | 38.1 ms  | 19.2 ms | 2.0x    |
| wheel scroll (median) | 38.4 ms  | 20.8 ms | 1.8x    |
| load                  | 2949 ms  | 1349 ms | 2.2x    |

### 4000 blocks in a single script

| metric                | before   | after   | speedup |
| --------------------- | -------- | ------- | ------- |
| DOM nodes             | 18741    | 598     | 31x     |
| pan (median)          | 66.0 ms  | 16.7 ms | 4.0x    |
| wheel scroll (median) | 61.2 ms  | 16.6 ms | 3.7x    |
| wheel zoom (median)   | 396.8 ms | 16.6 ms | 24x     |
| drag the whole script (median) | 130.2 ms | 16.7 ms | 7.8x |
| &nbsp;&nbsp;DOM during that drag | 18752 | 427 | 44x |

The document also stays flat as you scroll: it used to grow to 18741 nodes as
the viewport moved down the script, and now sits between 372 and 541 at every
depth.

## The core finding

Scratch was not slow at drawing. It was slow because too much was in the
document. 20000 blocks are roughly 250000 SVG nodes, and the browser does
style, layout and rasterisation for all of them every frame.

**`display: none` does not take an SVG subtree out of layout or style.** The
intersection observer already knew which stacks were off-screen and was hiding
126 of 134 of them, yet all 11468 `<text>` nodes were still laid out and
style-recalculated on every zoom frame. Only removing the element from the
document avoids it. Same scene, one frame:

| how off-screen blocks are hidden | frame    |
| -------------------------------- | -------- |
| not hidden at all                | 221 ms   |
| `display: none`                  | 147 ms   |
| detached from the document       | 19.6 ms  |

Measured with the DevTools Protocol's `Performance.getMetrics`, a 555ms zoom
frame was 198ms of browser layout and 263ms of style recalculation. About 15ms
was Blockly's own JavaScript. Reading that split is what made this obvious.

## Culling: three shapes of "off screen"

A real project needs three different mechanisms, because a next-connected block
is a DOM *child* of the block above it.

| situation                          | mechanism                                        |
| ---------------------------------- | ------------------------------------------------ |
| a whole stack is off-screen        | `setIntersects` — detach the stack's `<g>`        |
| the tail of a long script          | `setTailCull` — detach at the first block past the viewport, which takes the whole tail |
| the part of a long script already scrolled past | `setBlanked` — strip the block's own outline and fields, keep its group as the container for what hangs off it |

`setIntersects` remembers the parent it was removed from rather than assuming
the block canvas, because a block inside a frame lives in `frame.blocksGroup_`.
Detached stacks are re-inserted at their recorded paint order.

Two mistakes on the way here are worth recording:

- Culling only downwards left everything above the viewport in the document, so
  scrolling down a long script got steadily slower. That is what `setBlanked`
  fixes — a block above the viewport cannot be detached, because the rest of the
  script hangs off it, but its own drawing can go.
- The walk only followed the next-chain, which is useless for the common shape
  of a big script: a hat with two blocks in its next-chain and three thousand
  inside one `if`. It descends into statement inputs at their own offsets, so a
  cut can land inside a substack.

### Making the cull itself cheap

Deciding what to trim walks the whole script. On a 7000-block script that was
19ms, and it ran twice per scrolled frame: 40ms of a 60ms wheel-scroll frame
was JavaScript.

- **Hysteresis.** Each walk overshoots by `TAIL_CULL_HYSTERESIS` and the answer
  is reused until the viewport reaches the edge of it, keyed on the workspace
  geometry generation so an edit still invalidates it.
- **Incremental application.** Applying the answer was worse than computing it:
  the old code un-blanked every blanked block and restored every cut, then
  rebuilt the lot — thousands of DOM operations to move a boundary by a block or
  two. Blanks are diffed with a mark token, and cuts are left alone when the cut
  points have not moved, which is most frames, because the top and bottom
  boundaries cross block edges at different times.

The hysteresis wants to be *small*. Overshooting trades walks for content the
compositor has to carry, and once diffing made a walk cheap, DOM size dominated.
Wheel-scrolling the 19899-block project:

| hysteresis | average frame | p95     | peak DOM |
| ---------- | ------------- | ------- | -------- |
| 0 (walk every frame) | 33.4 ms | 45.6 ms | 5293 |
| 120        | 21.1 ms       | 34.3 ms | 5517     |
| **200**    | **19.6 ms**   | **36.4 ms** | **5723** |
| 600        | 20.0 ms       | 45.7 ms | 7174     |
| 1600       | 21.3 ms       | 69.4 ms | 10461    |

Net effect on that project: wheel scroll median 57.8ms to 16.4ms, JavaScript per
frame 40.0ms to 2.5ms.

## Frames: a fourth shape of "off screen"

A frame is a region the user drew round some scripts.  Collapsing one takes its
blocks off the screen, which makes it the only place where what is culled is
decided by the *user* rather than by the viewport.

Collapsing used to do one thing: `blocksGroup_.style.display = 'none'`.  The
core finding at the top of this document is that `display:none` does not stop
Blink laying out SVG text -- so collapsing bought almost nothing.  90 stacks of
11 blocks, all inside one frame, at 0.5 scale, panned 80 frames along the *same*
path in all three states (collapsing changes the workspace's content bounds, so
driving this with `scroll` has the three states looking at different places;
this drives the canvas `translate` directly):

| state | layout | style | JS | canvas nodes | `<text>` | stacks still in the document |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| expanded | 1.30 ms/frame | 1.56 | 1.21 | 1234 | 406 | 16 |
| collapsed (`display:none`) | 1.00 ms/frame | 1.26 | 1.13 | 1214 | 406 | 16 |
| collapsed (detached) | 0.36 ms/frame | 0.30 | 0.35 | 317 | 70 | 0 |

The middle row is what "collapsed it and nothing got faster" looks like: 1234
nodes became 1214, and not one stack actually left.

Collapsing now removes `blocksGroup_` from the document and takes the stacks
inside it out of the culling pass -- nothing about them is on screen, so there
is no reason to measure their bounds once a frame.  Three things go with it:

- **Coordinates.** `BlockSvg.getRelativeToSurfaceXY` sums transforms up the
  parentNode chain, and that chain ends at a group with no parent.  The detached
  group carries a `blocklyDetachedOwner_` and the walk carries on from the
  frame's own group -- carries on, rather than adding the frame's position and
  stopping, because a frame being dragged is parked on the drag surface with its
  own transform cleared and the rest of the loop is what knows to add the
  surface's translation.  Without it, a project saved while a frame is collapsed
  saves every block in it short by the frame's own position.
- **The label canvas.** `TextLayer` only repaints when something moved, and
  collapsing moves nothing: no render, no translate, the same number of top
  blocks.  The words of the blocks that had just left the document stayed
  painted across the collapsed bar.  Collapsing bumps `geometryGeneration_` and
  invalidates the canvas.
- **Membership.** `Frame.updateOwnedBlocks` and
  `Workspace.resetFrameAndTopBlocksMap` both skip a collapsed frame: it has
  nowhere visible to drop a block into, and nothing of its own to give away.

A frame's own drawing is culled too.  A frame is a rectangle, a foreignObject
with a live HTML `<input>` in it, a collapsed bar and eight resize handles --
a dozen nodes per frame, laid out every frame of every pan, off screen.  The
blocks inside are still culled separately and on their own bounds, since a stack
can stick out well past the frame that owns it.

### Before it can be collapsed, it has to actually be in there

All of that assumes the frame owns the blocks, and in an editor that gives its
palette a window of its own it owned none of them.
`BlockSvg.getRemovableToFrame` gated on `workspace.options.hasCategories` --
whether the workspace has a toolbox.  With the palette moved out, the main
workspace is injected with `toolbox: null`, the gate was false for every block,
and a frame collected nothing: a frame drawn round a script was a frame and a
script, and dragging or collapsing it left the script behind.  The gate is now
`options.frames` -- whether this workspace has frames at all.

The hit test changed with it.  It used to test a single point, the block's
top-left corner, so a stack sitting squarely inside a frame was refused when
that corner fell a few pixels outside.  It now tests the centre of the head
block: a script is dragged by its head and dropped where its head lands, and
testing the centre of the whole stack would keep a script several screens tall
out of every frame there is.

Beyond collapsing, this round also changed: the frame a dragged stack would drop
into lights up while the stack is still in the air; "Fit to Contents" joins the
frame's context menu, and a frame grows after a drop to enclose what it owns
(grow only -- shrinking a frame the user sized by hand is a change they did not
ask for); the collapsed bar reads "N blocks in M scripts" when a frame holds
more than one; and collapsing no longer shoves everything below the frame
upwards, which changed the project's layout, went on the undo stack, and was
synchronised to collaborators.

## Panning and zooming on a compositor layer

With layout and style near zero, panning and zooming still ran at 34fps and
30fps, and it was all rasterisation: changing the canvas transform makes Blink
re-rasterise everything on screen every frame.

**Blink only gives a compositor layer to an HTML element.** Applying the same
visual change to different elements:

| what carries the transform          | frame                | layout  |
| ----------------------------------- | -------------------- | ------- |
| the canvas `<g>` (what Blockly did) | 59.0 ms              | 0.1 ms  |
| CSS transform on the `<g>`          | 32.8 ms              | 12.5 ms |
| CSS transform on the `<svg>`        | 23.7 ms              | 11.4 ms |
| CSS transform on an HTML div        | 22.1 ms, median 17.0 | 0.1 ms  |
| nothing (idle)                      | 16.6 ms              | 0.0 ms  |

So the workspace drag surface — which existed in the codebase but was never
wired up, and put its transform on an `<svg>` — now wraps its svg in a div and
moves the div. Panning, wheel scrolling and zooming park the canvas on that
surface for the gesture and commit the real transform when it settles. The block
drag surface had both the same problems, and also set the `--scale` custom
property on the dragged subtree, invalidating the style of every block being
dragged.

Zooming needs a scale as well as a translation on the surface. The model
(`scale`, `scrollX`, `scrollY`) is updated normally throughout and the preview is
derived from it, so the committed state is computed from scratch and cannot
drift. A canvas maps a workspace point p to `p * scale + translation`, so
previewing at `baseScale` needs `scale(scale / baseScale)` on the surface.

The anchored-zoom arithmetic no longer reads the canvas' CTM, because the canvas
is not in the main SVG during a gesture. Computing it directly measures as
exactly equivalent: 0.000 workspace pixels of anchor drift over a round trip.

Moving the canvas onto the surface costs one ~66ms frame while the browser
rasterises it into the new layer, so the surface is held for `WHEEL_SETTLE_MS`
(500ms) after the last event.

### Why culling is not frozen during a gesture

An earlier version paused culling for the duration of a gesture and, on
mousedown, attached 0.3 viewports of slack on all four sides to pan into. On a
viewport full of scripts that more than doubled the document the moment the
mouse went down — 2870 nodes to 6516 — and every one of those is content the
compositor carries for the whole gesture. The freeze cost more than the churn it
avoided.

Sizing the slack towards the direction of travel halves the cost but does not
rescue it: shaking the workspace back and forth reverses direction faster than
the attached set can be re-armed. A check that flags any on-screen stack missing
from the document found 9 of 24 missing mid-gesture.

So the freeze is off and the slack is small. Culling every frame costs about
2.5ms of script and cannot blank anything.

| 8000 blocks at 0.68 zoom, scripts surrounding the viewport | frozen, 0.3 slack | now |
| ---------------------------------------------------------- | ----------------- | --- |
| DOM during the drag                                        | 6516              | 3108–4368 |
| average frame                                              | 23.8–31.8 ms      | 16.7–20.8 ms |
| p95                                                        | 33.1–56.8 ms      | 17.2–31.7 ms |

## Text measurement without a layout flush

Field widths came from `getComputedTextLength`, a forced layout flush, behind a
cache discarded at the end of every render pass. `Blockly.Field.getTextWidth`
now measures with a canvas 2D context and caches for the session. Canvas and SVG
metrics agree to under 0.013px, cost no layout flush, and work on elements that
are not in the document — which is what lets a detached stack re-render
correctly.

## The connection database

The database is a single array of every connection on the workspace, sorted by
y. Moving a block moves every connection under it, and each move spliced the
connection out and back in: two O(n) passes each. Dragging over a long script did
that for the whole script every frame.

Because every connection in a subtree moves by the same delta they keep their
relative order, and so do the ones that stay, so the new database is a merge of
two already-sorted lists — one pass instead of two splices per connection.
(`ConnectionDB.shiftConnections`, driven by `BlockSvg.moveConnectionsInBulk_`.)
Connections are tagged with a per-move token so the scan is an integer compare
rather than a hash lookup.

`moveConnections` over one drag: 240192ms to 722ms.

**The hazard.** The database finds a connection by binary-searching on its y, so
the shift has to update the coordinates itself. A caller that moved them first
would leave connections the database could no longer locate — which is exactly
how a first attempt at this failed and had to be reverted.

### getNeighbours scanned the whole workspace

`ConnectionDB.getNeighbours` walked outwards from a binary search, stopping on
`dy < maxRadius` where `dy = currentY - other.y_`. That terminates the backwards
walk, but walking forwards `dy` goes negative and the test never fails, so every
lookup ran to the end of the database. With `bumpNeighbours_` calling it per
connection after a drop, that was five seconds of the profile. The set returned
is unchanged: entries beyond the radius were already rejected by the distance
test.

## Rendering has to see a whole stack

Rendering a block laid out from a culled stack computes geometry for a truncated
one, so `render` puts the stack back together first. Two things follow:

- Trimming again is deferred to a microtask, which runs before the browser lays
  anything out. A single drop runs a dozen renders in one event handler;
  attaching and detaching a whole script between each of them cost far more than
  leaving it attached in between.
- `reattachIfDetached` has to check for blanked blocks as well as cut tails. A
  stack scrolled to its bottom has everything above blanked and nothing below to
  cut, and was being laid out with its own drawing missing.
- A blanked block's children have to remember what they were taken from, the
  same way a cut tail does (`blocklyCulledParent_`). `setBlanked` pulls the
  reporters, shadows and substacks out of the document, and a render that does
  not put them back -- a theme change, a variable rename, anything that
  re-renders every block -- asks each one where it is. `getRelativeToSurfaceXY`
  stopped at the parentless root and answered with the block's offset inside
  its parent as if it were a workspace position; `tighten_` then wrote that
  into the transform. Scrolling back up put shadows and argument reporters half
  a screen from their blocks, a custom block's prototype off its hat, and the
  label canvas painted those blocks' words in the middle of the viewport as
  ghosts. The marker is only honoured while the root really has no parent, and
  is cleared on restore and in `setParent`.

## Bugs this work introduced, and one it exposed

Recorded because most were invisible to state-based tests and only showed up on
screen.

- The `overflow: visible` rule was keyed on the class that became the wrapper
  rather than the svg, so the surface clipped every block at the edge of the
  original viewport the moment a gesture started.
- The zoom preview subtracted `factor * baseTranslation`. `setContentsAndShow`
  parks the canvas at `translate(0, 0)` and moves the translation onto the
  surface, so there is nothing left to compensate for; blocks slid sideways by
  exactly that amount during a zoom and snapped back on commit. Every state
  assertion passed, because the committed state was always right.
- Creating an intersection observer for flyout workspaces broke the flyout:
  `VerticalFlyout.createRect_` inserts before a block's group, which throws once
  that group is detached. Flyouts are not observed.
- `getRelativeToSurfaceXY` walks up the DOM and stops at a detached root, so
  every block inside a culled tail reported the wrong position. Cut roots record
  the origin they were removed from.
- **A zoom settling mid-drag left the workspace stuck to the pointer.** A zoom
  preview parks the canvas on the workspace drag surface; starting a gesture on
  top of one inherited it without cancelling the settle, which then handed the
  canvas back mid-drag. The gesture's own reset at mouseup threw out of
  `clearAndHide`, and that throw aborted the teardown, so `currentGesture_`
  stayed alive and the workspace never let go. `setupDragSurface` now commits a
  pending preview first, and `resetDragSurface` returns early rather than
  throwing when the surface is not active -- a throw there costs far more than a
  redundant call.
- **The block being dragged had its drawing stripped.** The flyout creates a new
  block at the workspace origin and only then moves it under the cursor. Scrolled
  deep into a script the origin is thousands of units above the viewport, so the
  first culling pass strips it — correctly, for where it was. Nothing put it
  back: once a drag starts, the block's drawing is on the drag surface while its
  workspace coordinates stay where the drag began, so every later pass tested a
  position the block was no longer at. `setIntersects` already refused to detach
  mid-drag; the tail cull had no such guard. Blocks now carry `beingDragged_`,
  set by `setDragging` for the whole dragged stack, and both paths honour it.

## Why not rewrite the renderer in canvas

`tests/canvas_probe.html` and `tests/svg_probe.html` draw the same workload
(910 block outlines, ~1500 labels) both ways at the same resolution:

|                                   | pan            | zoom           |
| --------------------------------- | -------------- | -------------- |
| SVG, transform on the `<g>`       | 59.0 ms        | 91.8 ms        |
| SVG, transform on a wrapping div  | median 17.0 ms | median 16.7 ms |
| canvas, full redraw every frame   | 47.2 ms        | 49.5 ms        |
| canvas, transform on the element  | 16.6 ms        | 16.3 ms        |

Canvas's immediate-mode redraw is *slower* than SVG re-rasterising. Its 60fps
comes from the same place SVG's does: the element carrying the transform is HTML
and gets a compositor layer. Wrapping the existing SVG in a div buys the same
frame rate without reimplementing hit testing, field editing, IME input,
accessibility and export.

## Still slow

- **A viewport full of scripts runs at 51–60fps, not a solid 60.** The remainder
  is text rasterisation. Hiding labels takes the same gesture from 22.1ms to
  17.0ms (59fps) with p95 33.0ms to 21.9ms, but labels vanishing while panning is
  a visible behaviour change and is deliberately not enabled.
- **Loading 19899 blocks takes about 5.4s.** Roughly 3.5s of that is
  `domToBlockHeadless_`, Blockly's own XML deserialisation, and about 1s is
  creating the SVG. Skipping the drawing for blocks that are culled moments
  later looks attractive and is not: see below.

### The dense viewport, and two things that did not work

A 20299-block project with every sprite loaded puts about 7100 nodes on screen
at 0.68 zoom -- wide custom blocks, genuinely visible, nothing culling can do
about them.  Panning that averages 23.3ms.  But the *median* frame is 16.7ms:
the average is dragged up by a few long frames, and those are not spread evenly.

Instrumenting every frame during a 120-frame pan: 117 frames were under 20ms, and
every frame over 30ms was one where culling changed the document.  The worst,
133ms, stripped fifteen blocks and cut two tails.  Frames where culling did
nothing were never slow.  Each attach or detach invalidates the compositor layer
and re-rasterises the screen, so a batch of them lands as one long frame.

Two attempts to spread that work, both measured and both reverted:

**Budgeting the hide direction.**  Hiding only affects blocks that have already
scrolled out of sight, so doing three per frame instead of fifteen should be
invisible.  It cut p95 from 57.5ms to 44.6ms -- and tripled the document, 7111
nodes to 20053, because the backlog never catches up across dozens of stacks.
The average got worse, not better.

**Trimming before attaching.**  A large script arriving cost an 863ms frame,
because inserting a subtree costs per node even when most of it is removed again
in the same task.  Cutting the tail while the stack is still out of the document
took that frame to 103ms -- but a detached stack does not report usable bounds,
so the limits came out wrong and the visible document tripled the same way.

What is left is inherent: a script entering the viewport has to be built and
rastered, and that is a long frame however it is scheduled.  Reaching a steady
60fps here means not having to insert it at all -- keeping blocks laid out but
undrawn, which is the same structural change the load section rules out.

### Why the load is not worth splitting render for

The obvious idea is to compute a block's geometry without drawing it, so the
97% of blocks that are culled milliseconds after load never touch the document.
`this.width` and `this.height` are assigned inside `renderDrawTop_` and
`renderDrawBottom_`, so that means separating the layout traversal from the DOM
writes -- a refactor of the whole vertical renderer.

Measured before attempting it, by replacing `svgPath_` and the field groups with
stubs so the traversal runs and the writes go nowhere:

| load, 19899 blocks              | median  |
| ------------------------------- | ------- |
| unchanged                       | 5383 ms |
| DOM writes skipped, layout kept | 5377 ms |
| render skipped entirely         | 4620 ms |

Skipping the writes saves nothing, and the geometry still comes out right. The
cost of `render` is the traversal, not `setAttribute`: the browser queues those
and does no work until something reads layout back. So the refactor buys
approximately zero and was not done.

What is left of the load is `domToBlockHeadless_` at roughly 3.5s -- Blockly's
own XML deserialisation, about 130us per block -- and about 1s of SVG creation.
Note also that an earlier measurement put render at 2682ms rather than 763ms;
load timings here vary by +-30% run to run, so anything based on a single run is
not trustworthy.

Two entries used to sit here and are worth recording as resolved, because both
conclusions were wrong in an instructive way.

Dragging inside a long script was 57–60ms, and a CPU profile put 76% of it in
`(program)` and 2.4% in JavaScript, which read as "nothing left to win by tuning
script". That was true and beside the point: the browser was doing that work
because the whole 4000-block stack was in the document. Culling the dragged
stack took it to 16.7ms. A profile says where time goes, not whether the work
was necessary.

Blocks appearing to paint over the toolbox and flyout was not a stacking bug.
The toolbox carries z-index 40 and is simply transparent, because the
`--theme-color-*` custom properties it uses have no defaults here — an embedder
supplies them. Workspace content showing through the palette is expected. The
real defect nearby was the opposite: a gesture clipped the canvas at the
palette's right edge, slicing blocks in half.

## Knobs

```js
// Keep labels at every zoom level (they are dropped below 0.3 by default;
// see the constant for what that threshold is worth at each zoom).
Blockly.IntersectionObserver.TEXT_MIN_SCALE = 0;

// Restore everything to the document: the pre-optimisation behaviour, for
// comparing the two side by side.
workspace.intersectionObserver.setEnabled(false);

// Stop trimming the parts of a long script outside the viewport.
Blockly.IntersectionObserver.TAIL_CULL = false;

// How far each cull walk overshoots, in workspace units. See the sweep above.
Blockly.BlockSvg.TAIL_CULL_HYSTERESIS = 200;

// Slack attached at the start of a gesture, as a fraction of the viewport.
Blockly.IntersectionObserver.GESTURE_MARGIN = 0.05;

// Pause culling for the duration of a gesture. Off; see the section above.
Blockly.IntersectionObserver.FREEZE_DURING_GESTURE = false;

// Below this many connections a subtree move uses the per-connection path.
Blockly.BlockSvg.BULK_MOVE_THRESHOLD = 64;

// How long collapsing and expanding a frame takes, in milliseconds; 0 jumps.
// The system's reduced-motion preference skips it too.
Blockly.Frame.COLLAPSE_ANIMATION_MS = 190;

// The height of the bar a collapsed frame shows, in workspace units.
Blockly.Frame.COLLAPSED_HEIGHT = 32;

// The slack "Fit to Contents" leaves round the blocks, in workspace units.
Blockly.Frame.CONTENT_PADDING = 32;

// Drop every cached text measurement, e.g. after changing fonts at runtime.
Blockly.Field.clearTextWidthCache();
```

## Measuring

The uncompressed build needs Closure Library:

```
npm install --no-save google-closure-library@20190301.0.0
```

`build.py` needs Python 2 to regenerate `blockly_uncompressed_vertical.js`. On a
Python 3 machine the loader can be generated directly from `core/`'s
`goog.provide`/`goog.require` declarations instead — it is only a list of
`goog.addDependency` lines plus boot boilerplate.

```
node tests/serve.js
```

`build.py` needs Python 2, so `node tests/build_compressed.js` drives the same
compiler jar with the same settings and also writes
`tests/perf_bench_compressed.html`, which loads the bundles instead of a hundred
source files. The compressed build measures identically to the uncompressed one
and every check listed under Verifying passes against it -- worth re-running
after any change, since the level is SIMPLE and a switch to ADVANCED would
rename the state this work adds.

- <http://localhost:8081/tests/perf_bench.html> — the bench panel: build a
  synthetic project of any size, import a real `.sb3` and pick a sprite, watch a
  live frame-rate meter and the number of DOM nodes actually rendered, and run
  the scripted measurements.
- <http://localhost:8081/tests/perf_bench.html?editor> — the same page with the
  panel collapsed to a frame-rate readout, so the workspace can be judged by feel
  rather than by benchmark.

`window.bench` is callable from an automated driver; append `?headless=1` so the
panel's own polling does not compete with it.

```js
bench.inject(); bench.load(8000);            // or bench.loadOneStack(4000)
bench.importSb3(arrayBuffer, targetIndex);   // bench.listTargets()
bench.pan(90); bench.dragBlock(90); bench.zoom(40);
bench.wheelScroll(90, 3); bench.wheelZoom(60); bench.dragIntoStack(60);
bench.editField(30); bench.createStack(30); bench.deleteStack();
bench.domStats(); bench.hiddenStacks(); bench.restoreAll();
```

Every movement benchmark reports `movedBy` and warns when it is zero — several
early numbers were measuring an idle frame because the gesture never actually
moved anything.

Read `Performance.getMetrics` over CDP around each call to separate JavaScript
time from browser layout and style time, and take a `Profiler` sample when the
split says the time is not in script. That is how the tail-cull walk and the
`getNeighbours` scan were found.

## Verifying

The culling paths have to be behaviour-neutral. Checked at 3000 blocks, and on
the 19899-block project:

- block count and serialised XML identical across a scroll round trip that
  detaches and restores 50 stacks
- all 4300 labels restored exactly after zooming to minimum scale, editing a
  field while the labels were detached, and zooming back
- no stack left with detached labels, and no orphaned text nodes
- dragging a block out of a stack still detaches it into its own top-level stack
- with culling on and off at the same scroll position, the set of blocks on
  screen is identical by type, label and position
- connection database invariants after every gesture at three project sizes:
  sorted by y, no duplicates, `inDB_` consistent, `findConnection` locates every
  entry, every connection that believes it is in the database is there, and
  stored coordinates match where the block was rendered
- no on-screen stack is missing from the document at any frame of a fast
  back-and-forth pan

Two notes on the harness itself:

- Comparing screenshots across two page loads is unreliable: it captures a stale
  compositor frame about one run in four, giving a bimodal 0%-or-11.7% result
  that is not a property of the code. Compare the on-screen block set — type,
  label and position — instead.
- `gconn`'s "a dropped block still connects" check fails on the unmodified
  upstream build too; its synthetic drop does not land on a connection.
