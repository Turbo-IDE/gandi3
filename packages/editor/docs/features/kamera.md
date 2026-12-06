# G-Kamera v0.2 (local port)

G-Kamera adds a camera projection to the stage so the project can scroll around a larger world without rewriting every sprite's coordinates. The local Gandi3 build bundles the extension; it does not need Gandi's extension service or a camera backend.

The port includes camera position, direction and zoom controls, follow and tween commands, world-bound checks, fixed-screen sprites, and sprite-folder helpers. Tween easing supports linear, ease-in, ease-out, and ease-in-out. `moveTo` and `spriteMotion` wait for their animation to finish. Camera state resets when the project is stopped.

The port is compatible with the GandiKamera extension ID and its v0.2 block opcodes. It is an independent local implementation, not the upstream extension bundle; pen/canvas integration and upstream-specific edge-hook behavior are not included.

Documentation for the original extension: [G-Kamera](https://getgandi.com/extensions/g-kamera).
