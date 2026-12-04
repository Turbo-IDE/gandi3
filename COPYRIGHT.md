# Copyright and third-party notices

Gandi 3 as a whole is released under the [MIT License](LICENSE), © 2026 kukemc and the Gandi 3 contributors.

Several directories are derived from other open-source projects and **remain under their original licenses**.
If you copy or redistribute code from those directories, follow the license that applies to them, listed below.
Files keep that license even if they are later moved to another directory.

## Directories under other licenses

| Directory | Derived from | License |
|:--|:--|:--|
| [`packages/vm`](packages/vm) | [scratch-vm](https://github.com/scratchfoundation/scratch-vm) © Massachusetts Institute of Technology, via [TurboWarp](https://github.com/TurboWarp/scratch-vm) and [Gandi-IDE](https://github.com/Gandi-IDE/scratch-vm) | [MPL-2.0](packages/vm/LICENSE) |
| [`packages/vm/src/third-party/scratch-parser`](packages/vm/src/third-party/scratch-parser) | [scratch-parser](https://github.com/scratchfoundation/scratch-parser) © Massachusetts Institute of Technology | [BSD-3-Clause](packages/vm/src/third-party/scratch-parser/LICENSE) |
| [`packages/render`](packages/render) | [scratch-render](https://github.com/scratchfoundation/scratch-render) © Massachusetts Institute of Technology, via [Gandi-IDE](https://github.com/Gandi-IDE/scratch-render) | [BSD-3-Clause](packages/render/LICENSE) |
| [`packages/blocks`](packages/blocks) | [scratch-blocks](https://github.com/scratchfoundation/scratch-blocks) / [Blockly](https://github.com/google/blockly) © Google LLC and Massachusetts Institute of Technology | [Apache-2.0](packages/blocks/LICENSE) |

MPL-2.0 is a file-level copyleft. Changes to files in `packages/vm` must stay under MPL-2.0, while the rest of the
project, which only uses the runtime, can stay under MIT.

The upstream Scratch Foundation repositories for scratch-render and scratch-paint have since been relicensed to
AGPL-3.0. Gandi 3's copies were forked before that change and are BSD-3-Clause. **Don't merge newer code from those
upstream repositories**, or the affected files would become AGPL.

## Bundled assets

| Asset | Where | License |
|:--|:--|:--|
| Costume editor fonts: Open Sans, Lato, Montserrat, Poppins, Playfair Display, JetBrains Mono, Press Start 2P, Silkscreen, Noto Sans SC | `packages/editor/src/paint2/fonts` | SIL Open Font License 1.1 ([details](packages/editor/src/paint2/fonts/LICENSE.txt)) |
| File icons, a subset of Material Icon Theme | `packages/editor/src/files/icons` | MIT ([details](packages/editor/LICENSES/material-icon-theme.txt)) |
| Lossless percussion SoundFont, extracted from MuseScore General | `packages/editor/public/soundfonts/percussion-hq.sf2` | MIT |
| Scratch stage fonts | npm package `scratch-render-fonts` | OFL 1.1 and others, as listed in that package |

SoundFonts that the editor offers for download (FluidR3 Mono GM, MuseScore General, TimGM6mb) are fetched from
public CDNs at runtime and are not part of this repository.

## Trademarks

"Scratch", the Scratch logo and the Scratch Cat are trademarks of the Scratch Foundation / MIT
(see [`packages/vm/TRADEMARK`](packages/vm/TRADEMARK)). Gandi 3 is not affiliated with or endorsed by the Scratch
Foundation.

The MIT License applies to the source code only and **does not grant any trademark or branding rights**. The **"Gandi"**
name, the Gandi logo, and related visual brand assets are the copyright and trademark property of
**[CCW (共创世界)](https://www.ccw.site)** and **[Cocrea](https://www.cocrea.world)**. Gandi 3 is an independent
open-source project supported and sponsored by CCW / Cocrea; derivatives and third-party commercial distributions may
not use the Gandi name or logo, or imply official endorsement, without prior written permission.

Characters and art used in the example projects under `examples/` were made for this project.
