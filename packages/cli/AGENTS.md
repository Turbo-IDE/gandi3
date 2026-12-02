# Gandi 3 Agent entry point

Package: `@kukemc/gandi-cli`, executable: `gandi`, Node.js 20+. Install with `npm install -g @kukemc/gandi-cli` (or prefix commands with `npx --yes @kukemc/gandi-cli`). No editor source or build is needed: the human opens https://gandi.kuke.ink/editor/ (or an editor on a site added with GANDI_CLI_TRUSTED_SITES, or a local editor) on the same computer. Install hooks never start the service or approve access.

## The path

```sh
gandi up                     # start the hub, wait for the editor, bind it (safe to repeat)
gandi guide game             # read before building a game: folder layout, art, tile map, physics, camera, light, sound, tests
gandi pull game              # the whole project as local files
# edit or create files under ./game with your own tools
gandi push game              # checked first; problems name the local file and line
gandi run --frames 120       # run in a background copy, then:
gandi view --output shot.png # look at the picture (camera, layering, light are only visible there)
gandi export --output game.sb3 --force
```

- The first time only, the HUMAN clicks **连接 CLI / Connect CLI** in Settings (gear, top right) > CLI and approves the exact website on the local authorization page (project read/edit/run, extension code, network). `gandi up` prints this and waits. Never auto-submit that consent, scrape credentials or bypass the browser's local-network permission. `gandi revoke` revokes all grants.
- A reloaded editor tab is followed automatically, and if it still holds the same project (it restores itself after a reload) the next command rebinds by itself. A different project is never written to without `gandi bind` / `gandi up`.
- `gandi up` restarts a hub that runs an older CLI; otherwise `gandi restart` after updating (error `E_HUB_OUTDATED`).

## Rules that save hours

- Choose native capabilities before writing your own: physics (side view and top down: character movement, slopes, ladders, swimming, crates), lighting, particles, tile maps, and the G camera for any scrolling world (`gandi guide recommended-extensions`).
- Pull, then edit, then push. A file changed in the editor since your last pull/push is a conflict: pull again (your edits are kept), or `push --force` only when you mean to overwrite.
- Every guide is short and written from real mistakes: `gandi guide index` lists them by task. Exact block syntax for this project: `gandi blocks WORD`. Each command has `gandi COMMAND --help`.
- Errors are JSON with a code; when one names a guide (hint), read it instead of retrying.
- Verify what you claim: run with real input (`gandi run --json '{"inputs":[...]}'`), read `gandi state --engine` and the `extensionWarnings` of a run, look at screenshots. Report what you did not test.
- Structure for humans too: one job per sprite, group names `UI//Score`, focused pages, named code frames, comments that say why (`gandi guide organization`, `layout`).

## Lower-level commands

Single files: `gandi read REF`, `gandi write REF --file F --base-rev REV|null` (binary files are base64 automatically), `gandi edit`, `gandi patch`, `gandi rm PATH --confirm`. Discovery: `gandi files`, `gandi grep`, `gandi outline`, `gandi extensions QUERY`, `gandi extension-blocks ID`. Tests: `gandi guide testing`, saved suites under `/自动化/tests/`. History: `gandi turn begin|undo`, `gandi restore save|list|apply`. Everything else: `gandi --help`.

Several agents on one machine share `GANDI_CLI_HOME` and use distinct `GANDI_CLI_PROFILE` names (a profile isolates the binding and the selected editor, not the credentials). In Git Bash set `MSYS_NO_PATHCONV=1` so refs starting with `/` are not rewritten into Windows paths (local folders for pull/push are unaffected).
