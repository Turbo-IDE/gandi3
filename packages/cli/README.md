# Gandi CLI

`@kukemc/gandi-cli` is an installable **local** Agent interface to the current Gandi 3 editor, not a second project implementation. Run the CLI on the user's computer and open the online editor at https://gandi.kuke.ink/editor/ (or an editor on a site added with `GANDI_CLI_TRUSTED_SITES`) in a browser on that computer; no local editor build is needed. The CLI calls the existing browser-side virtual-file system, schema/DSL compiler, permission checks, background runner, and collaboration sync. A local development editor is also supported. The first public npm release is `@kukemc/gandi-cli@0.1.0` (MIT). GitHub repository visibility is independent of the public npm package; no editor source/build is required.

```sh
npm install -g @kukemc/gandi-cli
# Source development only: from packages/editor/, npm install -g ./packages/gandi-cli
gandi up            # start the hub, wait for the editor, bind it; the first time the HUMAN clicks
                    # Settings (gear, top right) > CLI > Connect CLI and approves once on the local authorization page
gandi guide game    # building a whole game
gandi pull game     # the project as a local folder
gandi push game     # send local changes back (checked first)
gandi run --frames 120 && gandi view --output shot.png
```

`gandi up` does what the separate commands below do (`start`, `editors`, `use`, `bind`), restarts a hub left by an older CLI, and waits for an editor tab. A reloaded tab names the editor id it had before, so the CLI follows it; the tab also restores the project an agent was editing, and a binding carries over when the project identity is unchanged. `gandi pull` / `gandi push` keep `DIR/.gandi/sync.json` (id, revision and content hash per file) so pushes stay compare-and-swap: a revision that moved without the content changing is rebased, a real edit elsewhere is a conflict unless `--force`.

`gandi start` ensures one authenticated background CLI hub runs on `127.0.0.1:17396`; repeated starts reuse it. `gandi stop` shuts it down without revoking grants. No OS service is installed and no npm install hook starts processes. `gandi connect` remains foreground/debug mode. Start/stop reject custom legacy endpoints and never terminate a foreign PID or silently rotate credentials.

For the online editor, **Connect CLI** begins a challenge/verifier-bound, one-use handshake. A native local authorization form displays the exact requesting website and requires explicit human approval for project read/edit/run, extension code and networking. The official HTTPS website receives its own origin-bound credential, not the CLI master. Requests use an explicit header and omit cookies, so cross-site/third-party cookies are not required. The website credential is persisted in that website's localStorage: same-origin scripts/XSS can read it, unlike an HttpOnly cookie; authorize only a trusted site, revoke if compromised, and keep site CSP/dependencies protected. The hub stores hashes bound to the master credential, not raw website tokens. Clearing site data or using another browser requires new consent. The legacy local HTTP 127.0.0.1 editor flow retains its HttpOnly SameSite device cookie.

Browser local-network permissions, mixed-content policy, popup policy and site CSP must still permit loopback access. Denial is not bypassed and cannot be promised identical across browsers; actual online deployment/compatibility acceptance is separate from local protocol tests. Credentials are never placed in projects, URL queries or normal startup logs. Subsequently editors automatically discover independent loopback child bridges (up to eight live editors), without per-project pairing codes or port setup. `gandi editors` lists connected editors; `gandi use EDITOR_ID` selects explicitly. A single editor may be selected automatically, but a missing selected editor never silently redirects writes elsewhere. `gandi revoke` or editor Settings revokes device grants and cancels/closes active connections. For concurrent agents, share `GANDI_CLI_HOME` and set a distinct `GANDI_CLI_PROFILE` such as `hollow-knight` / `terraria`; editor selections and bindings are profile-local, while one device credential remains shared. Explicit `--legacy` or custom WS/HTTP port environment variables retain the old pairing transport for compatibility only. Browser pairing supplies its project generation; the reply includes session, generation and loading. Every forwarded call, including reads, carries session and generation. Project reset/load rotates the session and cancels outstanding requests; loading blocks tool calls. A binding (`gandi bind`, or `gandi up`) is necessary before **every nonreadonly operation**, including `run`, background-runner lifecycle, history and writes; without one they fail with `E_NOT_BOUND`. A dry-run patch and `edit --dry-run` (the separate `preview_edit` tool) are readonly with no approval; sandbox-script dry-run still requires binding because approved network requests may have side effects. Credentials live in the local user config directory (`GANDI_CLI_HOME` overrides its path); **do not copy pairing codes into the project, logs, or an Agent response**. `gandi connect --new-code` invalidates old stored browser pairing **only after both listeners successfully bind**; stop the existing bridge first. Any startup failure closes both listeners and preserves old credentials. The bridge owns a config-directory lock for its full lifetime (including random/custom ports), so another bridge cannot replace its credentials. A `cli-startup.lock` left by a crashed hub is reclaimed automatically when its process is gone (or nothing listens on the hub port). No remote-host or cloud editor access is promised.

For isolated ports, configure `GANDI_CLI_WS_PORT` and `GANDI_CLI_HTTP_PORT`; `0` asks the OS for an unused port. Clients use `GANDI_CLI_ENDPOINT=http://127.0.0.1:PORT` (a loopback HTTP origin) or `GANDI_CLI_HTTP_PORT`. The endpoint is saved with CLI binding so a binding cannot accidentally target another bridge. The human configures the editor's WebSocket URL to the displayed port. Browser WebSocket origins default to loopback editors and `https://gandi.kuke.ink`; use comma-separated exact `GANDI_CLI_ALLOWED_ORIGINS` for another trusted editor host. Origin-less native clients still require the pairing credential; unpaired connections have a limit and pairing timeout.

The existing `scripts/gandi-mcp.mjs` reuses a running CLI bridge as a thin stdio adapter. It exposes **`bind_project`**: inspect/read the paired project, then explicitly call it before nonreadonly tools. The adapter can initialize from an existing CLI binding for the same endpoint; it never automatically binds or rebinds on a write. If no CLI bridge exists, standalone MCP uses the same bridge/contract and still requires `bind_project`. Explicitly configuring an unavailable endpoint fails instead of silently opening another bridge.

## npm distribution

The package has a single `gandi` executable and supports tarball installation without editor source. Version `0.3.0` adds `up`, `pull`, `push`, `restart`, `guide game`, `state --engine` and following a reloaded tab; `push` needs the editor released on 2026-11-04 or later (older editors reject `write_files`). Version `0.1.1` added offline project-development standards and verified extension IDs. Authorized normal releases default to `latest`; the release process verifies the public tarball/install and updates/checks `latest` so an unversioned install receives the validated release. Use an exact version for reproducibility; `next` is only for explicitly requested previews. This guide-only patch retains the `0.1.0` service protocol identity, so compatible running hubs can be reused without a restart. Install:

```sh
npm install -g @kukemc/gandi-cli
gandi guide start
gandi start
# Open https://gandi.kuke.ink/editor/ (or another trusted site) on this computer.
# HUMAN: Settings (gear, top right) > CLI > Connect CLI, then approve the exact website once.
gandi doctor
```

Without a global installation, run `npx --yes @kukemc/gandi-cli guide start` and `npx --yes @kukemc/gandi-cli start`; use the same version for subsequent commands. `npm install -g @kukemc/gandi-cli@next` opts into the preview channel. Prefer a tested/pinned release for reproducibility; do not blindly self-upgrade a running service. Node.js 20+ and npm are prerequisites. Installing does not start processes, deploy the editor or grant project access. The CLI package is MIT-licensed; this does not change the licenses of the editor, VM or other project components.

## Project development standard

Before a new game or substantial feature, read these **offline, built-in** guides:

```sh
gandi guide development             # planning and delivery quality checklist
gandi guide recommended-extensions  # curated toolbox, not an exhaustive catalogue
gandi guide organization            # folders and feature-specific block pages
gandi guide layout                  # code frames, 2D positions and block-page inspection
gandi guide project-settings        # enhanced core/HQ options and current API limits
```

Physics (side-view **and** top-down), lighting and particles are broad default foundations for games; G camera is preferred for every scrolling world. The user-curated toolbox also includes layer management, advanced data structures, Dolly Pro, local variables, string processing, White Cat local storage/advanced mouse/input box, artistic text and canvas/advanced pen. Choose applicable native capabilities before hand-writing replacements; browse the full library and inspect actual blocks/docs because these descriptions are not exhaustive. Recommendations do not automatically install dependencies or invent install IDs. All 14 recommended extensions store verified, case-sensitive IDs (checked against the bundled catalogue and official service metadata). Skip name-search for these entries: query details/blocks directly; search only for new capabilities, alternatives or an unavailable ID.

Plan focused page folders instead of one enormous `main.js`; group related scripts in named code frames, explicitly position independent stacks in multiple columns, and write useful persistent comments explaining intent, units and contracts. Inspect block-page images as well as gameplay. Preserve human structure and scale conventions to the project. These guides are shared with browser/MCP `get_guide`, not only a README the agent may miss.

**Limits:** this change is development guidance, not a project-settings API or intelligent-layout implementation. Necessary project toggles still require the human's editor UI; do not edit hidden configuration comments. Current visual layout uses supported `@at`/`frame` syntax. These offline guides are included in `0.1.1`; the immutable `0.1.0` tarball stays unchanged. Browser/MCP guide sharing and the virtual guide file require the corresponding editor update; publishing the CLI alone does not deploy those browser changes.

## Normal read–edit–check–run loop

```sh
gandi files --kind blocks
gandi read '/scene~id/Sprite~id/main.js'
gandi guide syntax
gandi blocks 'motion.movesteps'
gandi extensions 'camera'
gandi extension 'knownMarketplaceID'
gandi check '/scene~id/Sprite~id/main.js' --file proposed.js
gandi write '/scene~id/Sprite~id/main.js' --file proposed.js --base-rev '<rev from read>'
gandi write '/scene~id/Sprite~id/battle/logic.js' --file logic.js --base-rev null
gandi run --json '{"frames":120}'
gandi state
gandi view --output stage.png
```

A sprite's own behavior belongs in its existing `main.js`; add a page like the one above only for a separable concern, and start its scripts with an event hat or they never run. Creating a new page auto-creates intermediate page folders; its compiler validates DSL on write. `gandi mkdir '/scene~id/Sprite~id/battle/'` creates an empty page folder. For patches, pass recorded revisions using `--revs revs.json`; dry-run does not change the work. `gandi call TOOL --json '{...}'` exposes the browser's advanced tool entry point. Output is JSON on stdout; errors are JSON on stderr with `code` and nonzero exit. The `--file`, `--args-file`, and `--stdin` options avoid shell quoting and argument-size limits.

**DSL syntax:** pages are JavaScript-flavoured text (`if (...) {...} else {...}`, `while (true) {...}`, `repeat(n, () => {...})`, `score += 1`, `items.push(v)`, template strings; other commands stay `category.block(...)`) that is never executed. It is lossless in both directions, so what `read` returns is the grammar `write` accepts: read, edit, write back at the same revision. `gandi guide syntax` lists the operators and the traps (1-based indexes, `+` text-vs-number, `===` is Gandi-only and case-sensitive, trig in degrees); older `control.if(...)` / `operator.add(...)` spellings still compile.

**Extensions:** discover configured bundled, extension-service and loaded-from-url entries without installing them. Introductions are searchable multilingual literal task descriptions; try actual task words in Chinese or English rather than assuming semantic matching. Exact marketplace IDs still use `gandi extension ID`. Looking is read-only; installation executes JavaScript. Authenticated device requests reuse the initial explicit extension-code grant without further dialogs; legacy/untrusted requests still require the editor user's approval. Source failures and incomplete scans mean unknown, not absent. See the bounded discovery commands below.

**Comments:** the editor stores examples inside Markdown `gandi-dsl` fenced blocks; the same project DSL printer/compiler powers dragging blocks into a comment and dragging them out. This branch intentionally does not parse legacy XML `blocks` fences as draggable examples.

## Exact text edits and saved regression suites

```sh
# edits.json is an OBJECT, not a bare array:
# {"edits":[{"oldText":"looks.say(\"old\");","newText":"looks.say(\"new\");","replaceAll":false}]}
gandi edit REF --edits-file edits.json --base-rev REV --dry-run
gandi edit REF --edits-file edits.json --base-rev REV
# Alternative: --json '{"edits":[...],"baseRev":"REV"}' or --args-file args.json
```

`edit --dry-run` forwards **`preview_edit`**, not a write tool with a dry-run flag: it returns diff/checks readonly, without session binding or approval. Commit forwards **`edit_file`** with exactly the same `{ref,baseRev,edits}`; it requires binding and only has `project-write` effects. Both enforce the original revision, perform sequential exact replacements and share the same prechecks. `oldText` must match; ambiguity fails unless optional `replaceAll:true` (default false). Neither operation installs extensions, including incomplete prechecks. There are 1–50 edits, nonempty `oldText`, and at most 512 KiB per text. `newText:""` deletes text. A revision conflict requires reread/reapply, never automatic force/retry.

`--edits-file`, `--json` and `--args-file` are mutually exclusive. Edits-file accepts only `{edits}`; JSON/args-file accepts only `{edits,baseRev}`. REF is **positional only**, so JSON `ref` is rejected even if equal. `baseRev` must come from the flag or JSON; both sources together are a duplicate error even if equal. `dryRun` and approval fields are never accepted as tool arguments.

Saved suites are ordinary VFS files of kind **`test`**, persisted through `write_file` at `/自动化/tests/<safe-name>.json`. Filename stem must match ASCII `^[A-Za-z][A-Za-z0-9_-]{0,63}$`; use `baseRev:null` only to create and read the original revision before updating. The suite format is:

```json
{
  "version": 1,
  "name": "Smoke",
  "cases": [
    {
      "name": "initial-score",
      "run": {"frames": 1, "read": {"variables": ["score"]}},
      "checks": ["score == 0"]
    }
  ]
}
```

Optional root `evidence` is `{logs:boolean,state:boolean}`. `run` inherits supported frame/input/setup parameters; `setup` is controlled state, not player input. Checks use the actual `assert` grammar (`score == 0`, not JavaScript or `variable.score`); query `gandi guide assertions` before writing checks.

```sh
gandi test-check --file suite.json --strict-exit  # or --stdin; validation ONLY
gandi write /自动化/tests/Smoke.json --file suite.json --base-rev null
gandi tests                                     # readonly list_files({kind:'test'})
gandi read '<canonical suite ref>'
gandi test '<canonical suite ref>' --expected-rev '<saved rev>' --strict-exit
gandi test '<canonical suite ref>' --expected-rev '<saved rev>' --case initial-score
```

`test-check` forwards `validate_test_suite({content})`, with 1–256 KiB content, and returns validity/diagnostics without executing tests or starting a runner. `test` forwards `run_test_suite({ref,expectedRev,caseNames?})`; it requires a saved revision, session binding and permission to read/run the project. Execution is not a readonly operation, but it does not require host editing permission. One `--case NAME` is allowed; repeated flags are rejected. Multiple filters use `gandi call run_test_suite --json '{"ref":"...","expectedRev":"...","caseNames":["one","two"]}'` (1–20 names, each 1–100 characters). There is deliberately no `--json` option on the simple `test` command.

Each case uses a **fresh background realm** from the **same captured project snapshot**, not prior-case state or a host-stage continuation. The host project is not mutated, but project-authored/third-party code still executes under normal runner consent; tests never automatically install extensions. Inspect snapshot/load requirements, explicit root `passed:boolean`, summary, per-case diagnostics and partial/budget evidence. Failed, error or incomplete execution is not a pass. An explicit case filter reports `scope.fullSuite:false`; cases outside that scope are intentional exclusions, not execution failures. `--strict-exit` accepts a passing selected scope, but never presents it as a full-suite pass. Unexpected skips still fail. `--strict-exit` preserves full stdout and returns 2 for invalid suites or failed execution; default semantic failure remains exit 0, protocol/argument/transport errors exit 1. An ordinary frame cap without unmet conditions is not itself a failure.

## Discovery and shared runtime interface

`gandi guide start|development|recommended-extensions|organization|layout|project-settings|project|organize|scenes|data-structures|examples|timing|performance|variables|testing|assertions|score|syntax|procedures|frames|comments` work offline; static grammar and executable project/testing recipes are shared with the editor. `guide extensions|physics|particles|lighting|camera-hud` provides query-first native assembly recipes offline as well. These are preparation, NOT a claim that opcodes/fields/extensions are installed: query `blocks` and the real project's rig `$fields`. Scripts and live schema discovery still query the paired editor. `gandi <command> --help` is targeted and offline; `gandi tools QUERY` filters descriptors locally. `gandi tools` emits descriptors with strict input JSON schema, effects, binding, approval and revision requirements. Unknown flags, duplicate flags, missing values, conflicting input sources and unknown/nested tool arguments fail before any request. `seconds` is not a runner argument; use `frames`.

`lib/tool-contract.mjs` is runtime-neutral ESM with TypeScript declarations in `lib/tool-contract.d.mts` (installed import: `@kukemc/gandi-cli/tool-contract`). Exports:

- `toolDescriptors`: frozen descriptor array; `toolContract`: frozen name → descriptor map.
- `validateToolArgs(name,args)`: returns the same valid args or throws `Error` with `code` (`E_TOOL`/`E_ARGS`), `message` and optional `path`.
- `requiresBinding(name,args)` / `isReadonlyTool(name,args)`: validate then return current binding policy.
- `timeoutFor(name)`, `isProjectGeneration(value)` (nonempty bounded string or nonnegative safe integer), `contractVersion`.

CLI, bridge and MCP import this single contract. Metadata is **not** approval or authorization: the browser must revalidate project context, cancellation, permissions and revisions at actual mutation boundaries. Timeout, HTTP abort/disconnect and reset send `{type:'cancel',id}` to the browser; this is not a claim that already-applied effects have been rolled back.

## Bounded extension discovery and unused-block previews

```sh
gandi extensions                         # configured entries, default page size 50
gandi extensions camera tracking --limit 20 --offset 0 --paged
gandi extensions '摄像头' --source bundled --search-in introduction
gandi extensions --source extension-service --tag games --unloaded --include-hidden
gandi extensions 'say hello' --search-in blocks --loaded
gandi extension-blocks EXACT_ID          # auto: loaded runtime first, else static preview
gandi extension-blocks EXACT_ID 'set value' --source static --limit 10 --offset 0
gandi extension-sources                  # configuration and source status, no arguments
gandi extension EXACT_ID                 # enhanced detail / exact marketplace lookup
```

`list_extensions` accepts optional `query` (maximum 256 characters), `limit` (integer 1–200, default 50), `offset` (integer 0–10000), `paged` (boolean), `source` (`bundled|extension-service|loaded-from-url|all`), `tag` (maximum 64 characters), `loaded` (boolean), `searchIn` (`introduction|blocks|all`) and `includeHidden` (boolean). CLI query words are joined literally; `--loaded` and `--unloaded` conflict, and `--offset` requests pagination like `--paged`. No-query discovery lists configured entries with bounded results, not an unbounded global dump. The existing `count/extensions/catalogue` response object remains: `count` is this page's returned count, while `total` is matching entries; inspect pagination plus scan/source status for failures or incomplete totals. There is deliberately no `--all` flag. `source:all` and `extension-sources` cover **all configured sources, not all Internet extensions**. A community marketplace (when the editor deployment configures one) has no verified enumerable full-text catalogue; use a known exact ID and never claim global completeness.

`get_extension_blocks` requires `extensionId` (1–128 characters) and accepts optional `query` (maximum 256), `limit` (1–200, default 50), `offset` (0–10000), and `source` (`auto|runtime|static`). `auto` prefers a loaded extension's runtime metadata; `runtime` never installs an unloaded extension. `static` previews unused extension block metadata by parsing source AST as **inert text**, never evaluating or executing it. Static previews are partial and **not authoritative runnable DSL** (`runnable:false`); computed definitions may be unavailable and dynamic menu contents remain unknown. A preview's failure or incompleteness is explicit, not proof that the extension lacks blocks. After an editor-user-approved install, query `gandi blocks` for the authoritative loaded runtime schema; that command's existing behavior is unchanged.

`list_extension_sources` accepts only `{}` and returns configuration/status. `lookup_extension` remains exact `extensionId`-only detail; no preview/install flags are accepted. The shared contract now exposes 40 descriptors. All discovery tools have read-only effects, `binding:none` and no approval capability. Catalogue and source fetching may use network to obtain inert text, but discovery never installs extensions, executes their JavaScript, or writes project CAS state. Tool metadata and client-supplied approval fields cannot authorize installation; malformed/unknown arguments are rejected before transport.

## Empty project cookbook and reliable verification

- `gandi guide project`: use a loaded scene's path segment as listed (any loaded scene; the one the human is editing does not change), create `/<scene>/Hero/sprite.json` with `--base-rev null` and JSON `{"name":"Hero","x":0,"y":0}`, then use the returned canonical IDs/paths. Omitted costumes give a red square; a wrong scene or nonfinite position is rejected before creation. The guide also gives a complete runnable `main.js` for Hero.
- `gandi guide organize`: group sprites by function with the folder part of the sprite name (`UI//Dialog`, `战斗//Bullet`; renaming moves a sprite), put each sprite's own behavior in its own `main.js`, cross-sprite flow in a coordinator sprite such as Director, shared logic on the Stage, and add pages only for separable concerns.
- `gandi guide scenes`: several scenes. Concepts (presence unloaded/loading/dormant/live, foreground, editing scene, entry scene, cross-scene sprites in `/全局~shared/`, scene versus global variables), `gandi scenes` and `scene.json`, management actions with `--confirm` dry runs and `pathMap`, `undo_turn` versus `restore`, running and testing (`run --scene --background --scenes`, `state --scene`, scene-qualified assertions and setup `第二关:Hero.x > 0`, `view --scene`, `gandi scene start|stop|show|switch|load|unload|...` on the runner only), the `gandiScene` DSL blocks and seven design patterns (menu/levels/results, background scenes, on-demand loading, passing parameters, cross-scene singleton sprite, variable scope, multi-scene smoke suite) whose skeletons are compiled and round-tripped by `src/agent/__tests__/sceneGuideSkeletons.mjs`.
- `gandi guide data-structures`: objects, lists and sets in variables with the Advanced Data Structures extension (old `moreDataTypes` and marketplace `test.moreDataTypes`). The sugar cheat sheet (`{}`, `o.a.b[i]`, `o.k = v`, `L.push`, `size()`, `store.*`, and for the marketplace version `new Set()`, `for...of`, `L.map/filter/reduce`), the two versions, callback parameters, dotted extension ids, the measured traps (object conditions are always true, `==` compares JSON text, no `.length`, auto-create off, references and `clone`, save format, compiled-mode differences) and compiled skeletons.
- `gandi guide examples`: a task index (what you want to write, which guide and skeleton to copy, the one thing to remember), four complete small projects (a shoot-em-up with Director/Player/Bullet/Enemy, backpack and save data as one object, a multi-scene game with parameters, a cross-scene HUD and a saved test suite, sets and callbacks for the marketplace extension), the check-then-run-then-assert routine after writing, and one-line fixes for the common error codes.
- `gandi guide timing`: which blocks yield a frame, when a procedure needs `@warp`, and `looks.costumenumbername` for the current costume.
- `gandi guide performance`: Gandi 3 compiles scripts by default and clones are cheap (thousands are fine), so do not ration clones, loops or broadcasts the way original Scratch needs; the default clone cap of 300 is raised with `gandi settings --set maxClones=unlimited`. Lists what really costs something (frame yields, mass collision checks, huge costumes, physics and lighting sizes) and how to measure with `run` (`ms`, `worstFrameMs`, `slowFrames`) against the 60 fps bar.
- `gandi guide score`: sound score JSON (instrument types, drum numbers, effect parameters, buses/sends, loop, master).
- `gandi guide variables`: DSL declarations create missing variables only during **write**; `check` is readonly. Existing declarations do not reset runtime values. The JSON alternative is an ID-keyed map; read/merge existing entries and preserve names/types/cloud flags. `E_VARIABLES` carries a usable example.
- `gandi read` returns `revisionDependencies`. `E_CONFLICT` includes expected/actual rev, changed component names (or `unknown` when baseline was evicted), and safe re-read/reapply advice. Full hidden/shared-state CAS stays authoritative; no force/retry loop is added. Hashed diagnostic baselines are bounded to 256 per shared VFS.
- `gandi guide testing` explains simulated time and continuation. Nominal project frame duration advances `timer/wait/glide/deltaTime/physics/particles`; real `ms` is separate. Audio/network/third-party wall clocks remain nondeterministic. `greenFlag:false` continues paused threads, `stopAfter:true` deletes them. Input frames are relative to each call, applied before the step; out-of-range input frames fail. Mouse coordinates are stage-centered; press/release across frames, not in the same frame. Controlled `setup` is not proof of player input.
- `gandi check|assert|run --strict-exit`: semantic failure returns **2**, while stdout still contains the full result and stderr contains `E_VERIFICATION_FAILED`. `check`, `test-check`, `patch --dry-run` and `call check` exit **2** on `valid:false` by default (stderr `E_CHECK_INVALID`; `GANDI_CHECK_EXIT=0` restores exit 0 for old scripts); `assert`/`run`/`test` keep exit 0 unless `--strict-exit`; argument/transport failures are 1. For run, unmet `until`/reported errors are failures; an intentional plain frame cap is not.
- `gandi guide assertions`: supports `== != > < >= <= contains`, not JavaScript/JSONPath. Example checks: `score >= 3`, `Hero.x > 0`, `Hero.visible == true`, `Hero.clones == 4`, `phase == "done"`.
- `gandi view --output stage.png` requests genuine PNG; `.jpg/.jpeg` requests JPEG. MIME/base64/magic bytes and extension are checked **before** writing. File previews that only encode PNG must use `.png`. Output describes renderer-only capture: no variable/list monitor DOM or editor chrome; bubble rendering is renderer-dependent.
- `gandi blocks control wait --paged --limit 10 --offset 0` supports AND-token search across opcode, DSL name, category and zh/en text. Explicit paged/offset mode returns total/hasMore/nextOffset; unpaged callers keep the legacy array.
- `gandi call runner_status` reports the latest load/compile/skin stage. Host-response timeouts are `E_RUNNER_TIMEOUT`, not proof of a runaway script; details include op/phase/limit. Runner SVG startup and task yields do not rely on hidden-frame rAF or per-frame nested timers.

## AI-friendly virtual filesystem queries

The existing `files`/legacy `search` remain compatible. These new commands use project sources only, not the host filesystem:

```sh
gandi files '**/*.js' --kind blocks --limit 50
gandi grep 'score' --glob '**/*.js' --context 2
gandi grep 'control.start_as_clone' --files
gandi grep 'myVariable' --count --case-sensitive
gandi read '<returned canonical ref>' --offset 20 --limit 80
gandi call view --json '{"capabilities":true}'
```

`find_files`/`search_files` return stable IDs, full revisions and sorted, revision+project-generation-bound cursors. Reuse `nextCursor` only with the identical query; a project edit/reset rejects it. Optional `--json` supports include/exclude glob arrays. `grep --regex` is deliberately a fixed-width safe subset (dot, anchors, character classes, d/w/s escapes); quantifiers/groups/alternation/lookaround are rejected, not interpreted as literals. Search is single-line; positions are 1-based UTF-16 and ends are exclusive. Binary data is skipped. Budget/oversize skips set `totalExact:false`, `truncated:true` and possibly `hasMore:null`; narrow the filters rather than claiming no matches. Existing source materialization/revision hashing may still process full files before the scan budget applies. Partial reads retain the FULL file revision: never replace the whole page with a partial snippet.

## Approval phases and native project export

Actual confirmation queue telemetry pauses execution budget ONLY during waiting-for-approval, with a separate cumulative 120-second cap. Run, sandbox scripts and saved test suites keep 180 seconds, view 60 seconds, other tool execution 30 seconds. Clients cannot submit approval frames as tool args. `gandi operations [ID]` reads the original bound session receipts after reset/disconnect; `gandi cancel ID` requests cancellation without promising rollback. A timeout/unknown outcome must not trigger blind reinstall/rewrite. Receipts are local process memory, bounded to 128 operations and 10 minutes, with a cumulative 16 MiB serialized result/error payload budget; a bridge restart loses them. Exact status includes `resultAvailable:false` / `resultUnavailableReason:"retained-payload-budget"` when payload cannot be retained; known outcome remains valid, the original live response is not truncated, and payload absence never authorizes rerunning. This is not a cap on total process heap or transient frames. Full WebSocket request/response envelopes are capped at 12 MiB. Successful HTTP responses carry operation metadata; current CLI normal output stays compatible.

```sh
gandi operations
gandi export --output complete-project.sb3
```

Export is session-bound and saves all native scenes/pages/assembly/library/media through the normal serializer. It does not run scripts/install extensions or mutate host options comments. The CLI validates MIME/ZIP/canonical base64/length/SHA256 before creating a NEW local file; existing files are never overwritten implicitly. The destination is never sent to the editor. Local publication writes/fsyncs an exclusive same-directory temporary file, then atomically hard-links it into the new destination without overwrite. Partial I/O cannot publish an incomplete destination. This requires a hard-link-capable filesystem and trusted destination directory; unsupported links fail closed without a rename fallback. Temporary cleanup is best-effort on OS failures. Printed response metadata uses a bounded structural allowlist, never arbitrary peer fields or base64 aliases. Default cap is 8 MiB compressed / 64 MiB uncompressed; edits/settings/reset during save discard output as `E_STALE_EXPORT`. Results show an archive-structure manifest, not a claim that visual effects work. Private project content (including secrets already authored into scripts/URLs) remains in the SB3; do not share it blindly. Existing authorized collaborative asset hydration may still run and modify asset caches. Reopen and reverify effects after export.

Runner read_state/assert/logs/view are pure snapshots: run/reload initializes background, readonly queries never silently load/start it. Missing/stale state is explicit. Logs use selected VM (background default), with separate host static lint and page errors. Renderer screenshots include renderer speech bubbles and renderer extension visuals but exclude DOM monitors/question UI/HTML/iframe/separate-canvas overlays/editor chrome. Selecting host-stage does not enable DOM composition. Live frame rate/stage dimensions override stale saved metadata in the isolated runner without mutating host comments. Frames are scheduling counts; compare 30/60fps with equal simulated seconds using deltaTime(seconds)/timer, not equal frame counts.

## Tests

```sh
cd packages/gandi-cli && npm test
cd ../.. && npm run typecheck
node src/agent/__tests__/mcp.mjs
node src/agent/__tests__/pixelsAndPages.mjs
node src/agent/__tests__/patchAndScripts.mjs
```

A source checkout can package the CLI with `npm pack ./packages/gandi-cli` and install the tarball. Published versions are on the public npm registry as `@kukemc/gandi-cli`.
