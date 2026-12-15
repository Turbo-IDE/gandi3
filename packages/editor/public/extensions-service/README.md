# Extension service mirror

A verbatim mirror of Gandi's official extension service bundle, synced by
`packages/editor/scripts/sync-extension-service.mjs`
(`pnpm --filter @gandi3/editor extensions:sync`).

- Source: https://static.xiguacity.cn/h1t86b7fg6c7k36wnt0cb30m/static/js/main.js
- Mirrored at: 2026-12-15T13:01:12.827Z
- Chunks: 123 (`static/js/`), catalogue chunk: `extensions.8a080a9a.js`
- The single public-path assignment in `main.js` is rewritten to read
  `window.__TURBO_EXT_SERVICE_BASE__` (injected by the editor from
  `assetUrl('extensions-service/')`); everything else is byte-identical to
  upstream, see `manifest.json` for per-file sha256.

Each extension keeps its own author's license (LGPL-2.1 by default in the
upstream `custom-extension` sources, with per-extension exceptions). This
directory is a redistribution of those bundles for offline/self-hosted use;
do not edit the chunk files by hand -- re-run the sync script instead.
