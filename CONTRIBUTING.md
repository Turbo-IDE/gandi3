# Contributing to Gandi 3

**English** · [简体中文](CONTRIBUTING.zh-CN.md)

Thanks for wanting to help! Gandi 3 is a community project. It becomes a real game engine only if people who love
Scratch build it together. Every contribution counts, whether it's a typo fix, a translation, a bug report, a doc
page or a whole engine feature.

## Ways to contribute

- **Report a bug.** Open an issue with the *Bug report* template. A small `.sb3` that reproduces it helps a lot.
- **Suggest a feature.** Open an issue with the *Feature request* template and describe the game you were trying
  to make. The problem matters more than a proposed solution.
- **Improve the docs.** Feature docs live in [`packages/editor/docs/features`](packages/editor/docs/features). Each
  page describes what the feature does *today*, with real screenshots.
- **Translate.** Interface strings use Chinese text as keys; translations live in
  `packages/editor/src/i18n/locales/<lang>.json`. See [`GLOSSARY.md`](packages/editor/src/i18n/GLOSSARY.md).
- **Write code.** Look for issues labelled `good first issue` or `help wanted`. For anything larger than a bug fix,
  open an issue first so we can agree on the approach before you spend time on it.

## Setting up

You need **Node.js 20+** and **pnpm 9**. Run `corepack enable` and the right pnpm version is picked up from
`package.json`.

```sh
git clone https://github.com/kukemc/gandi3.git
cd gandi3
pnpm install
pnpm dev                 # editor at http://localhost:5173
```

The editor loads the runtime (`packages/vm`), renderer (`packages/render`) and block engine (`packages/blocks`)
straight from source, so a change in any of them shows up without publishing anything. Two exceptions:

- **The runtime and renderer are pre-bundled by Vite.** After changing `packages/vm` or `packages/render`, restart
  the dev server with `pnpm --filter @gandi3/editor exec vite --force`.
- **The block engine is compiled.** After changing `packages/blocks/core` or `packages/blocks/blocks_vertical`, run
  `pnpm build:blocks`.
- **Engine extensions are bundled.** After changing `packages/fx`, run `pnpm --filter @gandi3/fx build`, which also
  copies the bundles into the editor.

## Before you send a pull request

```sh
pnpm typecheck           # the editor must type-check
pnpm test                # runtime + CLI unit tests
```

If you changed editor behaviour, also run the editor's unit tests for the area you touched (they sit in
`__tests__/` folders next to the code; run one with `node --test path/to/test.mjs`). For UI changes, check them in a
real browser. The browser acceptance tests in [`tests/e2e`](tests/e2e) cover the basics:

```sh
node tests/e2e/smoke.mjs
```

## Code conventions

- **Indentation**: 4 spaces. **Quotes**: single. **Line width**: about 100.
- **TypeScript** for new editor code. The runtime, renderer and block engine are JavaScript; keep them that way
  unless you're converting a whole module.
- **Comments explain why, not what.** Chinese or English comments are both fine; match the file you're editing.
- **Interface text goes through `t()`** from `@/i18n`. Don't hard-code strings in the UI. `pnpm --filter
  @gandi3/editor i18n:check` lists any you missed.
- **No new dependencies for small things.** The project writes its own zip writer, Markdown renderer and pinyin table
  rather than pull in packages. Ask in the issue first if you think a dependency is worth it.
- **Don't break saved projects.** Opcodes, argument names, menu values and project-file keys are permanent once
  released. Add new ones; don't rename old ones.

## Commit messages

Write a clear one-line summary, optionally followed by a blank line and details. We use the
[Conventional Commits](https://www.conventionalcommits.org) prefixes so the history is easy to scan:

```
feat(physics): add rope joints
fix(blocks): keep the palette open while dragging a block out
docs(tilemap): explain rule layers
perf(render): batch sprites that share a texture
```

Common types: `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `build`, `chore`. The scope is the area you
touched: `editor`, `vm`, `render`, `blocks`, `fx`, `physics`, `cli`, and so on. Messages may be in
English or Chinese.

## Pull requests

- Keep a PR focused on one change. Several small PRs are easier to review than one large one.
- Fill in the PR template: what changed, why, and how you tested it. Add before/after screenshots for UI changes.
- If you add or change a user-visible feature, update its page in `packages/editor/docs/features`.
- CI must pass. A maintainer will review; please be patient, this is a volunteer project.

## Licensing of contributions

By contributing, you agree that your contribution is licensed under the project's [MIT License](LICENSE). Files in
`packages/vm` are MPL-2.0, `packages/render` is BSD-3-Clause and `packages/blocks` is Apache-2.0; contributions to
those directories are licensed under the license of the file you're changing. See [COPYRIGHT.md](COPYRIGHT.md).

## Code of Conduct

Everyone taking part is expected to follow our [Code of Conduct](CODE_OF_CONDUCT.md). Be kind. Many people in the
Scratch community are young and learning; treat every question as a good one.
