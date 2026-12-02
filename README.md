<div align="center">

<img src=".github/assets/banner-en.jpg" alt="Gandi 3 — Scratch, rebuilt as a visual 2D game engine" width="100%">

**English** · [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-12E8E0?style=flat-square)](LICENSE) [![PRs welcome](https://img.shields.io/badge/PRs-welcome-FFE600?style=flat-square)](CONTRIBUTING.md) ![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white) ![React](https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black) ![Vite](https://img.shields.io/badge/Vite-5-646CFF?style=flat-square&logo=vite&logoColor=white) ![WebGL](https://img.shields.io/badge/WebGL-2D_renderer-990000?style=flat-square&logo=webgl&logoColor=white) ![pnpm](https://img.shields.io/badge/pnpm-workspace-F69220?style=flat-square&logo=pnpm&logoColor=white)

**[Launch Editor](https://gandi.kuke.ink/editor/)** · **[Documentation](https://gandi.kuke.ink/docs/)** · [Website](https://gandi.kuke.ink) · [Contributing](CONTRIBUTING.md) · [Changelog](packages/editor/docs/CHANGELOG.md)

</div>

---

**Gandi 3** rebuilds Scratch—the visual block language millions learned to program with—into a **visual 2D game engine**. You still write logic with familiar blocks, backed by a modern game-engine workflow: a dockable multi-panel workspace, multi-scene architecture, built-in physics, 2D lighting, particles, tile maps, animation state machines, an action-based input system, and a full profiler and debugger. Both the editor and runtime are engineered to stay responsive even on projects with tens of thousands of blocks.

Standard Scratch `.sb3` files and Gandi 2 projects open directly out of the box.

<div align="center">
<img src=".github/assets/en/editor.png" alt="The Gandi 3 editor: sprites and block palette on the left, a workspace in the center, and the stage floating at the top right" width="92%">
</div>

## Why Gandi 3

I'm an independent developer who genuinely loves Scratch. Visual blocks remain the most approachable way to program I know—direct manipulation, immediate feedback, and clear logic make building things a joy. Yet the moment you try to build a full-scale game, the ceiling shows up quickly: there is no built-in physics, 2D lighting, scene management, tile maps, or real debugger, and a single sprite with ten thousand blocks brings the editor to a crawl.

**Gandi 3 aims to bring a Godot- or Unity-caliber 2D game engine workflow to Scratch**—so newcomers can start in minutes and ship real games with the blocks they already know.

A solid foundation is already in place, though there is still plenty left to build. That is why the entire project is open-sourced under the **MIT License**: so the Scratch community can shape and maintain it together. Issues, ideas, and pull requests are always welcome.

> **Disclaimer:** Gandi 3 is an independent project. It is **not affiliated with or endorsed by** the Scratch Foundation, CCW, Gandi-IDE, or Cocrea.

## Core Features

### Modern Game-Engine Workspace

- **Dockable Layout:** Stage, sprites, workspaces, costumes, sound, and assets are all independent panels. Split, tab, float, or edge-snap them freely, save custom arrangements as layouts, and switch between them with one click.
- **Multi-Workspace & Script Organization:** Open multiple sprites' scripts side by side and drag blocks directly between them. Split a sprite's logic across multiple script pages, and organize long scripts into named, collapsible frames.
- **Multi-Scene Architecture:** Separate a game into menus, levels, and boss fights—each with its own stage, sprites, and variables. Scenes can run in the background or render inside another scene as picture-in-picture views.
- **Fast Search & Editing:** Global block search across every sprite and scene (with pinyin matching), batch find-and-replace for input values or whole blocks, and middle-click **Quick Add** that turns a typed phrase into a ready-to-drop stack of blocks.

<div align="center">
<img src=".github/assets/en/search.png" alt="Global search rendering live block matches across every sprite" width="72%">
</div>

### Built-In 2D Engine Systems

| | |
|:--|:--|
| **2D Lighting**<br>Point, spot, and directional lights, real-time sprite shadows, normal maps, emission, and bloom. Choose a visual preset and place a few lights to turn a scene into night, an interior, or a warm town square. | **Particles**<br>A full real-time VFX editor for fire, smoke, rain, snow, explosions, and magic—with multi-layer emitters, sub-emitters, and live preview. Attach effects to sprites or place them directly in a scene. |
| <img src=".github/assets/en/lighting.png" alt="2D lighting editor adjusting lights and shadows on a live stage"> | <img src=".github/assets/en/particles.png" alt="Particle editor previewing a campfire effect"> |
| **Animation**<br>Automatic clip detection from costume names, a timeline with event and property tracks, and state machines with transitions, blend spaces, layers, and parameters. Imports sprite sheets, Aseprite files, and GIFs. | **Tile Maps**<br>Square, isometric, and hex grids with terrain brushes, rule layers, and per-tile collisions and tags. Imports maps directly from Tiled, LDtk, and RPG Maker. |
| <img src=".github/assets/en/animation.png" alt="Animation state machine editor"> | <img src=".github/assets/en/tilemap.png" alt="Tile map editor"> |
| **Physics**<br>Rigid bodies, colliders, joints, fluids, soft bodies, ropes, and force fields. Configure physical behavior visually in the rig editor—ready the moment you click the green flag. | **Input System**<br>Action-based input abstraction with rebindable keys, key groups, gamepad support, on-screen touch controls, and a ready-to-use in-game keybindings screen. |

### Integrated Art & Audio Tools

- **Costume Editor:** An infinite-canvas vector and bitmap editor with layers, boolean path operations, masks, blend modes, text on a path, onion skinning, tweens, and WebM export. GIFs and videos work natively as costumes.
- **Music Workstation:** A multi-track arranger, piano roll, per-track mixer with effect chains, a SoundFont instrument library, and a waveform editor.

<div align="center">
<img src=".github/assets/en/paint.png" alt="Costume editor" width="80%">
</div>

### Debugging & Performance Diagnostics

An 11-tab **Debug Workbench** built to pinpoint both logic bugs and frame drops:

- **Breakpoints & Stepping:** Step in, step over, and step out, along with conditional, variable, broadcast, and clone breakpoints.
- **Profiling & Inspection:** Frame performance recording, live watch expressions, render statistics, and memory inspection.
- **Automated Diagnostics:** 13 built-in diagnostic rules that identify common performance bottlenecks and explain how to fix them.
- **Live Overlays & Static Checks:** An F3-style on-stage debug overlay plus a **Problems** panel that catches issues as you edit.

<div align="center">
<img src=".github/assets/en/debug.png" alt="Debug workbench overview and performance diagnostics" width="60%">
</div>

### Engineered for Large Projects

Both the editor and runtime were rebuilt for scale. All benchmarks below come from measured before-and-after runs on the same machine; see the [editor](packages/editor/docs/features/performance-editor.md) and [runtime](packages/editor/docs/features/performance-runtime.md) performance reports for methodology and full results.

| Benchmark | Before | Gandi 3 |
|:--|--:|--:|
| Zoom a sprite with **19,899 blocks** | 1,679 ms / frame | **17 ms** (97×) |
| Pan the same workspace | 140 ms / frame | **17 ms** (8×) |
| DOM nodes in that workspace | 106,690 | **3,345** (32×) |
| **10,000 clones**, each running its own script | 38 fps | **60 fps** (locked) |
| Canvas-extension project (120 fps cap) | 30 fps | **118 fps** (3.9×) |

### Text Syntax, Code Mode & AI Workflows

- **Block Text Syntax:** Every script converts losslessly to a JavaScript-like text syntax and compiles back into identical blocks. Control flow, operators, variables, and lists read like familiar code.
- **Code Mode (Experimental):** Edit a script page directly as text with autocompletion and debugger integration.
- **[Gandi CLI](packages/cli):** Connect AI coding agents such as Claude Code and Codex directly to the project open in your browser. Agents can create sprites, write blocks, draw costumes, configure physics and lighting, then run the game headlessly, capture screenshots, and verify runtime variables before handing the result back.

```js
const score = stage.variable("score", 0);

when.flagclicked(() => {
    score = 0;
    repeat(10, () => {
        motion.movesteps(10);
        if (sensing.touchingobject("_edge_")) {
            score += 1;
            looks.say(`bounced ${score} times`);
        }
    });
});
```

```sh
npm install -g @kukemc/gandi-cli
gandi up          # connect to the editor open in your browser
```

### More Capabilities

- **Collaboration & History:** Real-time multiplayer editing (live collaborator cursors and per-user undo), version history, and a project-level asset library.
- **Code Files & Extensibility:** Store JS, Python, JSON, GLSL, and other files directly inside a project, backed by an extension system and plugin API.
- **Expressive Blocks:** Expandable-argument blocks (`➕` / `➖`) and enhanced custom blocks supporting C shapes, return values, custom colors, and async execution.
- **Personalization & Devices:** 11 built-in themes with a Theme Studio, bilingual English/Chinese interface, and tablet touch support.

**[Browse the full feature documentation →](https://gandi.kuke.ink/docs/)**

## Getting Started

Requires [Node.js](https://nodejs.org) 20+ and [pnpm](https://pnpm.io) 9 (run `corepack enable` to activate the matching pnpm version).

```sh
git clone https://github.com/kukemc/gandi3.git
cd gandi3
pnpm install
pnpm dev          # start the editor at http://localhost:5173
```

Common workspace commands:

```sh
pnpm typecheck                      # type-check the editor
pnpm test                           # run runtime and CLI unit tests
pnpm build                          # production build (engine extensions + editor)
pnpm build:blocks                   # recompile the block engine with Closure Compiler (see packages/blocks)
```

## Repository Structure

Gandi 3 uses a monorepo organized by engine subsystem so cross-cutting changes can land in a single pull request:

```
packages/
  editor/    Editor UI: Vite + React + TypeScript
  vm/        Runtime: threads, scheduler, compiler, scenes, tile maps, animation, input
  render/    WebGL renderer: skins, compositing, tile-map rendering
  blocks/    Block editor, forked from scratch-blocks (Blockly)
  fx/        Lighting, particle, and physics engine extensions
  cli/       Gandi CLI for AI agents (published to npm as @kukemc/gandi-cli)
tests/e2e/   Browser acceptance tests
examples/    Sample projects
```

Feature documentation lives in [`packages/editor/docs/features`](packages/editor/docs/features/README.md). The hosted online services (collaboration backend, community workshop, and website) are maintained separately and are not included in this repository.

## Contributing

Gandi 3 is built for and with the Scratch community, and contributions of every size matter—whether fixing a typo, improving translations, writing documentation, reporting a bug, or building a new engine system.

- Read the **[Contributing Guide](CONTRIBUTING.md)** for development setup, code conventions, and pull request guidelines.
- Browse issues labeled `good first issue` to find approachable starting points.
- Follow our **[Code of Conduct](CODE_OF_CONDUCT.md)**.
- Found a security vulnerability? Please report it privately via **[SECURITY.md](SECURITY.md)** rather than opening a public issue.

## Acknowledgements

Gandi 3 stands on the shoulders of the open-source Scratch ecosystem. Our sincere thanks to the projects and teams that made this possible:

- **[Scratch Foundation](https://scratch.mit.edu)** · [GitHub](https://github.com/scratchfoundation)<br>
  For creating Scratch and open-sourcing its runtime, renderer, and block architecture—inspiring millions of creators around the world. Gandi 3 builds directly upon [`scratch-vm`](https://github.com/scratchfoundation/scratch-vm), [`scratch-render`](https://github.com/scratchfoundation/scratch-render), [`scratch-blocks`](https://github.com/scratchfoundation/scratch-blocks), and [`scratch-parser`](https://github.com/scratchfoundation/scratch-parser).
- **[TurboWarp](https://turbowarp.org)** · [GitHub](https://github.com/TurboWarp)<br>
  For pioneering the Scratch compiler and runtime optimizations that dramatically expanded what Scratch projects can run. Gandi 3's runtime draws directly on [`TurboWarp/scratch-vm`](https://github.com/TurboWarp/scratch-vm) and `@turbowarp/*` packages.
- **[Gandi-IDE](https://github.com/Gandi-IDE)**<br>
  For open-sourcing runtime and renderer enhancements built for ambitious projects and helping grow the Scratch creator community, including [`Gandi-IDE/scratch-vm`](https://github.com/Gandi-IDE/scratch-vm) and [`Gandi-IDE/scratch-render`](https://github.com/Gandi-IDE/scratch-render).
- **[Google Blockly](https://developers.google.com/blockly)** · [GitHub](https://github.com/google/blockly)<br>
  For building the extensible visual programming library that underpins `scratch-blocks` and Gandi 3's block workspace.

We are also grateful to the broader open-source community and every contributor who reports issues, shares ideas, or submits pull requests.

## License

Gandi 3 is open-sourced under the **[MIT License](LICENSE)**.

Directories derived from upstream projects retain their original open-source licenses:

- **Runtime** (`packages/vm`): **[MPL-2.0](packages/vm/LICENSE)** (`scratch-parser` under BSD-3-Clause)
- **Renderer** (`packages/render`): **[BSD-3-Clause](packages/render/LICENSE)**
- **Block Editor** (`packages/blocks`): **[Apache-2.0](packages/blocks/LICENSE)**

See **[COPYRIGHT.md](COPYRIGHT.md)** for full directory-level attributions and bundled asset licenses.

"Scratch" is a trademark of the Scratch Foundation. Gandi 3 is not affiliated with or endorsed by the Scratch Foundation.

<div align="center">
<br>
<sub>If Gandi 3 helps you build something you're proud of, consider leaving a ⭐ so more creators can find it.</sub>
</div>
