# Runtime and compiler performance

Two workloads were unusable: a software raytracer written in blocks ran at 2.3
frames per second, and ten thousand clones each running their own script ran at
38fps with every single frame over budget. This document records what the
bottlenecks actually were, what changed, and how to re-measure.

The work spans this repo and `../scratch-render`; the renderer half is the
larger win for the clone workload and is described here rather than separately,
because neither half makes sense alone.

## Results

Chrome, Intel UHD integrated graphics, drawing buffer 720x540 (the native
480x360 stage at this machine's 1.5 device pixel ratio). Before and after are
two source trees measured back to back on the same machine.

### 10 000 clones, each with its own thread, all drawn

| metric                       | before  | after   | speedup |
| ---------------------------- | ------- | ------- | ------- |
| frame rate, cap 60           | 38.7fps | 61.1fps | 1.6x    |
| frame rate, cap 120          | 38.2fps | 97.6fps | 2.6x    |
| frame time, median           | 24.3 ms | 9.9 ms  | 2.5x    |
| frame time, p90              | 30.7 ms | 14.2 ms | 2.2x    |
| frame time, p99              | 47.8 ms | 18.0 ms | 2.7x    |
| of which rendering           | 13.6 ms | 3.1 ms  | 4.4x    |
| frames over budget at cap 60 | 100%    | 2.4%    |         |
| frames over budget at cap 30 | 7.4%    | 0%      |         |

Before, thirty frames a second was not reliably held. After, thirty is free,
sixty holds, and uncapping to 120 gets 97.

### The raytracer

`Full raytracer! (with reflections, textures, cube intersection and more) v1.1`
— 1336 blocks, 19 custom blocks, one sprite drawing every pixel with the pen.

| metric                       | before   | after   | speedup |
| ---------------------------- | -------- | ------- | ------- |
| frame rate in the browser    | 2.3fps   | 7.9fps  | 3.4x    |
| frame time in the browser    | 245.4 ms | 80.3 ms | 3.1x    |
| frame time in node, res 2    | 285 ms   | 85 ms   | 3.4x    |
| frame time in node, res 1    | 1140 ms  | 326 ms  | 3.5x    |

### VM alone, measured in node against a stub renderer

| scenario                        | before  | after   | speedup |
| ------------------------------- | ------- | ------- | ------- |
| 1 000 clones, frame             | 0.44 ms | 0.21 ms | 2.1x    |
| 3 000 clones, frame             | 1.63 ms | 0.95 ms | 1.7x    |
| 10 000 clones, frame            | 8.55 ms | 5.73 ms | 1.5x    |
| 10 000 clones, spawning them    | 608 ms  | 280 ms  | 2.2x    |
| 3 000 clones, frame, interpreted| 4.41 ms | 4.14 ms | 1.1x    |
| 3 000 clones, spawning them     | 89 ms   | 111 ms  | 0.8x    |

The interpreter barely moves, which is expected: almost all of this is in the
compiler and the renderer, and the interpreter only picks up the scheduling
fixes. Spawning three thousand clones got slower; see "The one regression".

### Extension blocks

Extension blocks (and the handful of native blocks on the compatibility list,
such as `say` and `play sound`) are not compiled into inline code; the compiled
script calls the primitive through the compatibility layer. That layer used to
be a generator per call. Measured in node, warp loop, nanoseconds per
iteration, best of three, same session:

| Loop body | Interpreter | Before | After | Change |
|:--|--:|--:|--:|--:|
| one extension reporter + one extension command | 1025 | 282 | 39 | 7.2× |
| six native operations + one extension reporter | 3742 | 176 | 85 | 2.1× |
| a call to a custom block whose body is one extension reporter | 1428 | 154 | 61 | 2.5× |
| the same, non-warp (every iteration yields) | 1282 | 791 | 296 | 2.7× |

Extensions do not change at all for this; see "Every extension block ran
through a generator" below.

An extension that wants more can put a `compile` field on a block in
`getInfo()` (`src/compiler/extension-compile.js`): a declaration
(`sync`, `returns`, `pure`), a JavaScript template for the block body with
`$ARG` placeholders, and for conditional and loop blocks `$SUBSTACK` /
`$YIELD`. Same loop, one reporter and one command per iteration, ns:

| | Interpreter | Plain call | `sync` + `returns` | Template |
|:--|--:|--:|--:|--:|
| one extension reporter + one extension command | 1015 | 37 | 29 | 3 |
| a call to a custom block whose body is one extension reporter | 1395 | 64 | 15 | 2 |

The template case beats the hand-inlined upper bound measured earlier (10)
because `returns: 'number'` also lets the variable that receives the result
live in a numeric slot. The editor ships such fields for library extensions
nobody maintains (`packages/editor/src/vm/compileProfiles/`); with them,
"more comparisons", "string processing" and "bit operations" blocks go from
240–415 ns per call to 11–48 ns, checked block by block against the
interpreter over seven argument sweeps (empty, text, negative, fractional,
zero, padded, exponent).

The same was then measured on the extension library itself
: every fast-path block of every
extension that loads in node, 797 blocks across 49 extensions (the
Interpreter extension's task blocks run away when called thousands of times
in a loop and were left out), called 20 000 times from a warp loop, old and
new compiler alternating rep by rep. Per call the median went from 504 ns to
393 ns, a saving of about 100 ns that is the same for every block because it
is the generator, the two closures and the stack frame that are gone. What
that is worth depends on how heavy the block itself is: 102 blocks got more
than 3× (comment blocks, FPS, sensor, stretch, clip/blend, WebHook getters,
whose own work is a few tens of nanoseconds), 195 got 1.5–3×, 324 got
1.1–1.5× (string, regex, bigint, struct utilities), and 176 got less than
1.1× (MarkDown and BBcode DOM work, IndexedDB, matrix maths, date
formatting, where the block's own cost is microseconds). The interpreter is
at 1949 ns median for the same calls. The inlined call form's extra gain over
the shared-helper form is a microbenchmark result: it needs V8 to inline the
block itself, which happens for a two-line block and not for a real one. On
the library the two forms differ by 5–25% on the lightest blocks and by
nothing measurable elsewhere.

## What was actually slow

### Every extension block ran through a generator

`irgen` sends every extension block to `descendCompatLayer`, and `jsgen` turned
each one into `yield* executeInCompatibilityLayer(...)`: a generator object and
two closures allocated per call, plus the `yield*` delegation, around
120–170 ns on top of the ~50 ns the call itself costs. The Gandi extension
library (`Gandi-IDE/custom-extension`, 35 extensions and 603 blocks that load
in node) shows what those calls actually are: 90% of the block functions are
plain synchronous functions, 5% return promises, three call `util.yield()`,
eight are custom conditionals or loops built on `util.startBranch()`. The
generator was paying for the rare case on every call.

### The raytracer was spending its time on variable access, not arithmetic

The generated code is fine. The cost was in how a Scratch variable is stored: a
`Variable` object whose `value` field has held both strings and numbers over its
life, so V8 keeps it as a tagged pointer and every non-integer write allocates a
heap number. The same arithmetic, measured three ways:

| variable storage                  | 2M iterations |
| --------------------------------- | ------------- |
| `Variable` object, `.value`       | 48 ns/op      |
| one-element `Float64Array`        | 12 ns/op      |
| plain JS locals                   | 8 ns/op       |

Everything else the compiler could do was worth less than closing that gap.

### At ten thousand clones the renderer was making ten thousand draw calls

Splitting a 13.8ms draw with the draw call and the uniform upload stubbed out in
turn:

| part of the per-sprite draw            | cost   |
| -------------------------------------- | ------ |
| the loop, building uniforms, texture params | 7.3 ms |
| `twgl.setUniforms`                     | 3.4 ms |
| `twgl.drawBufferInfo`                  | 3.1 ms |

All three are "once per sprite", so all three have the same answer. Note the
draw call itself is the *smallest* of the three — the instinct to blame the GPU
would have been wrong.

Raising the drawing buffer from 720x540 to 1920x1440 — seven times the pixels —
only took the draw from 21.6ms to 29.8ms, confirming it was call-bound rather
than fill-bound.

### Starting a hat on a new clone scanned every running thread

`startHats` looks for an existing thread on the same script before starting one.
For hats that allow only one thread per script it did that with a linear scan of
the whole thread list. Creating clone number *n* scanned *n* threads, so
spawning three thousand clones did four and a half million comparisons.

### The thread map was rebuilt from scratch every frame

`threadMap` is maintained incrementally by `_pushThread`, `_restartThread` and
the sequencer. The full rebuild in `_step` existed only to drop threads that had
been killed. It cost a string key and a map insert per running thread per frame:
21% of the frame at three thousand clones.

### Three more per-frame scans over every thread or target

- Script glow collection copied the whole thread list with a spread and then
  asked, per thread, whether its target was on screen.
- The run-status counter joined the running and finished thread lists into a new
  array to count monitor threads in it.
- Edge-activated hats walked every executable target once per hat type per
  frame, even when no script in the project used that hat.

## What changed

### Compiler (`src/compiler/`)

- **Numeric variable slots** (`numeric-variables.js`, new). A whole-project
  analysis decides which variables are only ever written numbers — following
  "set to (another variable)" and "set to (a custom block parameter)" to a fixed
  point, using each call site to decide a parameter. Those variables move into a
  `NumberSlot`, a small object whose single field V8 keeps unboxed; `value`
  becomes an accessor over it so the interpreter, monitors and serialization are
  unaffected. Compiled code reads `_slot.v` directly. Redone whenever a block
  container resets its cache, and undone when the compiler is switched off.
  Extensions write `variable.value` behind the analysis's back, so a variable an
  extension block names in a menu or text input is never a candidate, and a
  non-number written through the accessor evicts that instance: the id is
  marked non-numeric for good, compiled scripts are discarded, and threads of a
  clone still being made (Dolly Pro writes its presets in `addTarget`, after the
  clone's hats were started and compiled) are compiled again.
- **Custom block inlining** (`jsgen.js`, `tryInlineProcedure`). A stack call to
  a small, non-yielding, non-recursive procedure is expanded in place. Constant
  arguments are substituted, which lets the rest of the generator fold them;
  other arguments are evaluated once into locals, in call order. "Stop this
  script" inside an inlined body becomes a labelled break, and the body is
  generated under its own warp setting, so a warp procedure inlined into a
  non-warp script still does not yield.
- **Specialisation on constant arguments** (`jsgen.js`, `procedureReference`).
  A procedure too big to inline but called with constant arguments gets a
  separate compiled copy with those constants substituted. In the raytracer this
  turns five string comparisons and a chain of branches into nothing.
- **Constant folding.** Arithmetic, comparisons, `sin`/`cos`/`sqrt`, and
  case-insensitive string equality against a constant are all evaluated at
  compile time when both sides are known. Comparisons fold through the same
  helpers the generated code uses, so the semantics are Scratch's, not JS's.
- **Fewer NaN guards.** An operand that is a finite constant means the result
  cannot be NaN, so the `|| 0` guard and the slow comparison path are dropped.
- **Common subexpressions on parameters.** `sin(angle)` and `cos(angle)` of a
  procedure parameter are computed once at the top of the function; parameters
  are never reassigned, so this is exact.
- **`strEqualsCI`** (`jsexecute.js`). Comparing against a constant string
  lower-cases the constant at compile time and tries an exact match first, so
  the common case allocates nothing.
- **Extension blocks are called from the generated code itself**
  (`jsgen.js`, `generateCompatibilityLayerCall`; `jsexecute.js`,
  `executeInCompatibilityLayerSlow`). A command, reporter, boolean or hat
  block that goes through the compatibility layer is now emitted as
  `a0 = {inputs}, bu.init(thread, id, null), a1 = fn(a0, bu)` followed by
  `if (thread.status !== 0 || isPromise(a1)) yield* executeInCompatibilityLayerSlow(a1, a0, fn, id, thread, isWarp, flags)`
  (reporters use a conditional expression of the same shape; `a0`/`a1` are
  one pair of locals per generated function, enough because a nested reporter
  in the inputs finishes before the enclosing object literal is assigned).
  The point is that every call site calls exactly one function: V8 inlines the
  extension manager's wrapper and usually the block itself, and the inputs
  object then never escapes. A first version routed all call sites through one
  shared `executeInCompatibilityLayerFast` helper; its inner call was
  polymorphic, nothing inlined, and it cost 58 ns per call against 20 ns for
  this form. For the 90% of library blocks that finish synchronously that is
  the whole cost. Only when the block returned a promise, called
  `util.yield()` / `util.yieldTick()` or stopped the thread does the generated
  code continue into the generator, which behaves exactly as the old layer did:
  waits the promise, or re-executes the block with the same stack frame until it
  stops yielding. Conditional and loop blocks keep the old path because they
  carry branch state. The stack frame is created on first use
  (`compat-block-utility.js`) instead of allocated per call; the slow path
  keeps whatever frame the first execution created. The inputs are evaluated
  before `init()` so a nested compatibility-layer reporter cannot leave its own
  block id on the thread, and the current thread comes from the generated
  function rather than the shared global, so an extension that steps another
  thread from inside a block (lpp, advancedControls) cannot leave the layer
  looking at the wrong thread.

### Scheduling (`src/engine/`)

- **`startHats` finds an existing thread by key** for `event_*` and `control_*`
  hats, using the map that is already keyed on target and top block. Extension
  hats honour `runtimeOptions.hatsConcurrency` and keep the scan.
- **`removeKilledThreads`** compacts the thread list in place and removes only
  the dropped threads from the map, replacing the per-frame rebuild. A flag set
  by `_stopThread` skips the pass entirely when nothing was stopped.
- **`Thread.getId` caches its key.** Target and top block never change once a
  thread is pushed.
- **`_collectGlows`** is a method rather than a closure rebuilt each frame, tests
  the two boolean fields before the target, and the whole scan is skipped when no
  target is on screen.
- **`hasScriptsForOpcode`** answers "does any target have a script with this
  opcode" from a cache, so an edge-activated hat that nothing uses costs nothing.
  Invalidated by `Blocks.resetCache` and by adding or removing a target that owns
  its own blocks — a clone shares its sprite's, so spawning never invalidates it.
- **`allScriptsByOpcodeDo` remembers the last block container.** Clones share
  their sprite's and sit next to it in the executable list.
- **The run-status counter stops at the first non-monitor thread** instead of
  counting them all; only zero versus non-zero matters.
- **Cloning copies flat maps directly** (`rendered-target.js`). Graphic effects
  and edge-activated hat values were copied with a JSON round trip per clone.
- **"Key pressed?" memoises the key-name conversion** (`io/keyboard.js`).
- **Setting the pen colour skips a colour-space round trip**
  (`extensions/scratch3_pen/index.js`).

### Renderer (`../packages/render/src/`)

- **Batched sprite drawing.** `sprite.vert` gains an `ENABLE_instancing` variant
  whose model matrix arrives as four `vec4` attributes instead of a uniform;
  `RenderWebGL._drawThese` collects runs of consecutive drawables that need
  nothing per-sprite but their own position and share a costume texture, and
  draws each run with one `drawArraysInstanced`. Ten thousand clones of one
  sprite become **one draw call**. Anything with an effect, its own projection or
  a special skin falls back to the per-sprite path, and a run must be at least
  `INSTANCING_MIN_BATCH` long to be worth batching.

  Watch out for one thing: an attribute divisor is state on the attribute slot,
  not on the program. A batch resets the divisors it set, or the next
  non-instanced draw reads its vertex data one sprite at a time and renders
  nothing recognisable.
- **Texture filtering is applied once per texture, not once per sprite**
  (`_setTextureMinMag`). Filtering lives on the texture object, so re-applying it
  for every sprite sharing a costume was thousands of redundant GL calls a frame.
  `PenSkin` goes through the same method so the record cannot go stale.
- **Fencing answers in the caller's array** instead of allocating one, and
  `_drawThese` assigns the projection uniform directly rather than through an
  `Object.assign` with a throwaway object literal.

## The one regression

Spawning three thousand clones went from 89ms to 111ms. Promoting a variable to
a slot defines an accessor on it, and a clone's variables are promoted one at a
time as it is created. It is a one-off cost against 0.68ms saved on every
subsequent frame, so it pays for itself in twenty frames; by ten thousand clones
spawning is 2.2x *faster* anyway, because the quadratic hat scan dominates there.

Moving the accessor to a prototype would remove it, but a prototype accessor is
not an own property, and Gandi's `$monitoringVariable` hook spreads a variable
into an event payload. Not worth it for a cost that repays in under a second.

## What was tried and did not work

Measured, rejected, and worth not re-trying:

- **Converting number-only procedure parameters once on entry.** No measurable
  difference; V8 already handles `+x || 0` on a number well.
- **Typing those parameters as numbers in the generated code.** Consistently 5%
  *slower*.
- **Caching the fence bounds on the Drawable.** Mathematically exact — 7000
  clamped positions across 1000 sprites of varying size, direction and rotation
  style matched to the last bit — but 5% slower, because the transform is
  recomputed once a frame for drawing regardless; caching only moves the work.
- **Reusing scratch arrays for sprite movement.** No effect on the median. It
  does help the tail slightly under a real renderer, and it is kept for that,
  but do not expect it to show up in an average.
- **Larger inlining budgets.** 300 nodes or a 8000-node budget is 10-20% slower
  than 150/2500: past a point the generated function is too big for V8 to
  optimise well.

## Correctness

The renderer change is the risky one, so it was checked by rendering the same
paused frame with batching on and off and comparing every pixel:

- 10 000 clones: **0 differing pixels**, maximum channel delta 0.
- A scene built to break batches up — seven graphic effects, mixed sizes, hidden
  sprites, mixed rotation styles, pen lines between sprites — formed 103 separate
  batches over 529 sprites with the rest falling back, and again **0 differing
  pixels**. Picking still answered.

For the VM: 192 integration and unit tests pass, the 94 compiler snapshots
match, and 39 hand-written cases cover clone and hat scheduling (one thread per
clone, hats not restarted while running, restart after stopping, clones deleting
themselves, the clone limit), numeric slots (NaN, string writes from outside,
demotion when the compiler is switched off, clones, serialization) and inlining
(early return, argument order, missing arguments, boolean parameters, warp
bodies, recursion, size limits).

Six tests fail and failed before this work: five corrupted-asset fixtures and
one extension permission case. The snapshot runner compares strings exactly, so
on Windows it also fails whenever snapshots are checked out with CRLF; running
it with `--update` rewrites them with LF and git, which normalises line
endings, sees no change.

The compatibility-layer fast path was checked against the old layer directly:
a script exercising nested promise reporters, `util.yield()` with
`util.stackFrame`, `util.yieldTick()`, a block that only touches its stack
frame on its second execution, a `startBranch` loop, `peekStack()` and
`stopThisScript()` produces an identical log, identical call counts and the
same number of ticks under the old and the new compiler, in warp and non-warp
procedures (a local benchmark script (not included in this repository), which takes the
root of a second source tree to compare against). All 94 snapshots change, and
every changed line is the call form; `test/integration/tw_compat_layer_fast_path.js`
keeps the semantics covered.

The Gandi extension library was then run through both compilers block by
block (a local benchmark script (not included in this repository), `OLD_ROOT` names the tree with
the previous compiler). Every extension that loads in node — 51 of the 52
files with a `getInfo`; the last one has a syntax error in its source — is
registered in a test VM, and each command, reporter, boolean and hat block is
executed with its default arguments under the interpreter twice, under the
new compiler and under the old one. 946 blocks: 793 took the fast path, 40
the promise/yield path, and 8 conditional or loop blocks the unchanged branch
path. The old and the new compiler agree on every block except one FPS
counter that reads the wall clock. The interpreter disagrees with both
compilers on 20 blocks, all for reasons that predate this work: the compiler
passes numeric-looking text inputs as numbers (`"114514"` arrives as
`114514`, which changes `typeof`, string concatenation and object keys), one
block reports elapsed time, and one `async` block resolves to `undefined`,
which hangs the interpreter's thread but not the compiler's.

## Knobs

```js
// Renderer, in scratch-render
RenderWebGL.INSTANCING_ENABLED = false;  // one draw call per sprite, as before
RenderWebGL.INSTANCING_MIN_BATCH = 4;    // shortest run worth batching

// Compiler
JSGenerator.inlining = false;            // never inline a custom block
JSGenerator.specialization = false;      // no constant-specialised copies
JSGenerator.INLINE_MAX_SIZE = 150;       // largest procedure to inline, in IR nodes
JSGenerator.INLINE_BUDGET = 2500;        // total inlined nodes per script
JSGenerator.INLINE_MAX_DEPTH = 4;
JSGenerator.SPECIALIZE_MAX_VARIANTS = 8; // copies kept per procedure

// Limits that are not performance work but that these workloads need
vm.setRuntimeOptions({maxClones: Infinity});   // default 300
vm.setFramerate(120);                          // default 30
```

`INSTANCING_ENABLED` is the one to reach for first if a project renders oddly:
turning it off restores the previous drawing path exactly, so it isolates the
renderer change in one step.

## Measuring

Neither limit above is exposed in the editor, so a clone stress test has to set
them from the console. With the editor open:

```js
__engine.vm.setRuntimeOptions({maxClones: Infinity});
__engine.vm.setFramerate(120);
```

The clone project used here: one sprite, a green-flag script that clones itself
N times inside a "run without screen refresh" custom block, and a "when I start
as a clone" script with a forever loop that changes x and y by its own velocity
variables, turns, flips those variables at the stage edges, and accumulates a
little arithmetic. Spawning inside a warp block matters — a plain `repeat`
yields once per iteration, so ten thousand clones would take ten thousand frames
and the measurement would be of spawning, not of running.

To time a frame, wrap `runtime._step` and `runtime.renderer.draw` and collect
`performance.now()` deltas. Report the distribution, not the mean: the median
says what the code costs and the p99 says whether sixty frames a second is
actually being held. Count achieved frames per second separately — with
`setInterval` driving the loop, a step that overruns its interval does not drop
the rate to zero, it just lowers it, and only counting invocations shows that.

Two things will waste a day if you do not know them:

- **The drawing buffer is not the stage size.** At a 1.5 device pixel ratio a
  480x360 stage is a 720x540 buffer. Read `gl.drawingBufferWidth`, and if you
  change it, check it again at the end of the measurement — something else may
  have changed it back.
- **Each measurement leaves a tab holding ten thousand drawables.** A few of
  those and the integrated GPU is saturated and every later number is fiction.
  Close them, and check the machine is actually idle before believing an
  absolute figure. Ratios from two trees measured back to back survive a noisy
  machine; absolute numbers do not.

The VM half can be measured in node with a stub renderer, which is far quieter
than a browser and enough for everything except the drawing. The stub needs
`getFencedPositionOfDrawable`, `updateDrawablePosition`,
`updateDrawableDirectionScale`, `createDrawable` and `draw`; with a renderer
attached, motion blocks request a redraw and a frame becomes exactly one pass
over the threads, which is what the browser does. Without one the sequencer
keeps stepping until its work budget runs out and you measure something else.

The extension-block numbers come from a local benchmark script (not included in this repository):
it registers a two-block extension in a test VM, builds the loop scenarios as
blocks, and times them under the interpreter, the compatibility layer, and two
prototypes that are not in the tree (a call that also drops the `yields` flag
so the custom block inlines, and extension-supplied code generation in the
style of PenguinMod's `registerCompiledExtensionBlocks`). `VM_ROOT` points it
at another source tree for an A/B, `WARP=0` makes the loop yield, `DUMP=1`
prints the generated code. `ext-survey.js` and `ext-load.js` next to it are
the static and dynamic surveys of the extension library.
