// Executable startup/project/testing recipes are shared with the paired runtime; installed block schema stays runtime-only.
import {projectGuides} from './project-guides.mjs';
import {dslGuides} from './dsl-guides.mjs';
import {nativeGuides} from './native-guides.mjs';
import {developmentGuides} from './development-guides.mjs';
import {gameGuide} from './game-guide.mjs';
export const guides = {
    ...projectGuides,
    ...dslGuides,
    ...nativeGuides,
    ...developmentGuides,
    game: gameGuide,
    start: `Gandi 3 local Agent startup:
PROJECT WORK: before writing a game or substantial feature, read gandi guide development, then recommended-extensions, organization and layout. Prefer native physics (side-view AND top-down), lighting and particles as broad default foundations; use G camera for any scrolling world. Investigate full extension capabilities before handwriting replacements. Deliver focused page folders, named code frames, meaningful comments and a readable two-dimensional layout, not one enormous main.js/vertical column. guide project-settings covers enhanced core blocks/HQ and the current unsupported settings interface. Full policy is progressive, not a dump of every extension schema.
1. Run gandi start (idempotent background service). gandi connect is optional foreground/debug mode; gandi stop closes the service without revoking grants. In the online editor (https://gandi.kuke.ink/editor/ or another trusted site) the HUMAN clicks Connect CLI in Settings (gear, top right) > CLI and approves the exact website on the local authorization page ONCE, covering project edits/execution, extensions and networking. Browser local-network permission may additionally be required and cannot be bypassed. Granted websites reconnect after reloads/service restarts without copying codes or configuring ports. gandi doctor reports the next step; gandi editors lists projects; gandi use EDITOR_ID selects one. Local HTTP 127.0.0.1 editors retain cookie-based device authorization at http://127.0.0.1:17396/authorize. Never auto-submit consent or scrape credentials; revoke with gandi revoke or editor Settings.
2. Run gandi doctor, then gandi bind to explicitly pin the current project session before writes, run, history or other nonreadonly tools. Project/tab changes invalidate this binding; inspect the new project before rebinding. MCP clients use bind_project instead (or an existing persisted CLI binding).
3. Discover: gandi overview; gandi files --kind blocks; gandi files '**/*.js' --kind blocks; gandi grep 'score' --glob '**/*.js' --context 2; gandi outline; gandi read REF --offset 1 --limit 100. The editor is a virtual source tree, not a mirrored host directory. Read the actual project paths and revisions, do not invent them.
4. Before writing, read the index in gandi guide examples (what to write -> which guide and skeleton to copy, plus four complete small projects). Query gandi guide project (sprite/page structure and a complete first script), organize, scenes (several scenes: gandi scenes, per-scene run/state/assert, scene blocks, design patterns), data-structures (objects, lists and sets in variables with the Advanced Data Structures extension), examples (task index and complete example projects), timing (frame yields and @warp), performance (Gandi 3 compiles by default and clones are cheap: do not ration them like original Scratch), syntax, procedures, comments, extensions, scripts or score for current instructions. gandi blocks QUERY reads installed schema; gandi extension-sources reports configured source coverage; gandi extensions QUERY searches introductions and candidate vocabulary with pagination; gandi extension EXACT_ID returns introductions/authors/docs; gandi extension-blocks EXACT_ID QUERY confirms registered block metadata or inert partial source previews without installation. A static preview is not executable DSL and dynamic menus stay unknown. Missing network catalogues are incomplete/unknown, not proof of absence. Extension installation can execute third-party code; authenticated once-authorized device requests reuse that grant without further dialogs. Legacy/untrusted requests still require separate human approval. Device trust never bypasses collaboration permissions, cancellation or revision guards.
5. Check a draft with gandi check REF --file draft.js, then write using the original revision: gandi write REF --file draft.js --base-rev REV. null is only for creating. Focused replacements: gandi edit REF --edits-file edits.json --base-rev REV --dry-run previews diff/checks readonly without binding or approval; omit --dry-run to commit the same checked edits. edits.json contains {"edits":[{"oldText":"exact text","newText":"replacement","replaceAll":false}]}; neither preview nor commit installs extensions. gandi patch --file changes.patch --revs revs.json supports batches; --dry-run validates without committing. Failed rollback is best-effort and must be reported honestly.
6. Verify with gandi run --json '{"frames":120}', gandi state, gandi view, gandi logs and gandi assert --json '{"checks":["..."]}'. frames is the real limit; seconds is not supported. Background runner is default; host-stage affects the editor stage. For saved regressions query guide testing/assertions; test-check --file suite.json --strict-exit validates without executing, write valid JSON to /自动化/tests/Smoke.json with base-rev null, tests lists saved suites, and test REF --expected-rev REV --strict-exit runs fresh isolated cases from one captured snapshot. Tests require an executable bound project, never auto-install extensions and must report partial/skipped diagnostics honestly.
7. Save native whole-project output with gandi export --output NEW.sb3 and reopen to verify. For timeout/approval uncertainty inspect gandi operations [ID] before retrying; gandi cancel ID does not undo committed effects.
8. gandi tools returns input JSON schemas, effects, binding, approval and revision metadata. gandi call TOOL --json '{...}' covers advanced calls. Unknown options/arguments, duplicates and conflicts are errors before requests; do not ignore them.
Use gandi --help for the command index. Errors are structured JSON on stderr and return a nonzero exit.`
};

/**
 * What to read for which task. One source for `gandi --help`, `gandi guide index` and the hint on errors:
 * an agent that has never seen Gandi picks a guide by the task in front of it, not by guessing topic names.
 */
export const guideIndex = [
    ['game', 'building a whole game from nothing: the folder, art, tile map, player physics, camera, light, sound, testing (start here)'],
    ['development', 'planning a game or any substantial feature (read first: what a well-built Gandi project looks like)'],
    ['project', 'creating sprites, pages, costumes; where files live; deleting things; a complete first script'],
    ['examples', 'you want a skeleton to copy: task index plus complete small projects'],
    ['syntax', 'writing or fixing DSL (how JavaScript-looking code maps to blocks); any check diagnostic you do not understand'],
    ['variables', 'declaring, renaming or removing variables and lists; data shared between sprites; reading another sprite\'s values'],
    ['data-structures', 'objects, arrays, sets or JSON inside variables (inventories, save data, tables)'],
    ['procedures', 'custom blocks (define / call, arguments, return values)'],
    ['timing', 'waits, loops that must finish in one frame (@warp), anything that behaves differently frame to frame'],
    ['performance', 'many clones, slow frames, deciding whether an optimisation is needed'],
    ['physics', 'collision boxes, rigid bodies, gravity, platformer or top-down movement'],
    ['lighting', 'lights, shadows, materials'],
    ['particles', 'particle emitters on a sprite or in the scene'],
    ['tilemap', 'tile maps: terrain with slopes and one-way platforms, painted as text; water, ladders by tag'],
    ['camera-hud', 'a scrolling world, a camera that follows, HUD that stays fixed on screen'],
    ['recommended-extensions', 'choosing extensions before writing something by hand'],
    ['extensions', 'finding, installing and querying an extension\'s blocks'],
    ['scenes', 'menus, levels, several screens: multi-scene projects'],
    ['organize', 'naming and grouping sprites and pages; when to split a page'],
    ['organization', 'which responsibility goes in which sprite or page'],
    ['layout', 'arranging scripts and frames on a page so a human can read them'],
    ['frames', 'grouping scripts on a page in a labelled frame'],
    ['comments', 'attaching comments to blocks'],
    ['score', 'music and sound scores'],
    ['testing', 'running the project with real input, sampling motion per frame, screenshots, saved test suites'],
    ['assertions', 'the assertion syntax used by assert, run.until and test suites'],
    ['project-settings', 'frame rate, clone limit, compiled mode and other project settings'],
    ['start', 'connecting to an editor for the first time, the whole workflow in order']
];
const indexLines = guideIndex.map(([topic, when]) => `  gandi guide ${topic.padEnd(22)} ${when}`).join('\n');
guides.index = `Guides by task. Read the one that matches what you are about to do BEFORE doing it: each is short, offline, and written from real mistakes.
${indexLines}
More topics need a paired editor (they describe the current project): scripts, diagnostics.
If something looks impossible (no way to delete, no way to read another sprite, no camera...), it usually exists under another name: check "What lives where" in gandi --help and the guide for that area before reporting it as unsupported. What the CLI really cannot do is listed there too.`;
/** Topic to suggest for an error code; first matching prefix wins. */
export const guideForError = code => {
    const table = [['E_VARIABLES', 'variables'], ['E_AMBIGUOUS_VAR', 'variables'], ['E_SCENE', 'scenes'], ['E_UNKNOWN_SCENE', 'scenes'],
        ['E_SETUP', 'testing'], ['E_TEST', 'testing'], ['E_CHECK', 'syntax'], ['E_DSL', 'syntax'], ['E_UNKNOWN_ARG', 'syntax'],
        ['E_MDT', 'data-structures'], ['E_DEGRADED_WRITE', 'extensions'], ['E_EXTENSION', 'extensions'], ['E_VARIABLE_SCOPE', 'scenes'],
        ['E_NO_EDITOR', 'start'], ['E_NOT_BOUND', 'start'], ['E_HUB_OUTDATED', 'start'], ['E_SYNC', 'game'], ['E_NO_BRIDGE', 'start'], ['E_NO_DEVICE_HUB', 'start'], ['E_AUTH', 'start'], ['E_BINDING', 'start'],
        ['E_READ_ONLY', 'project'], ['E_NOT_FOUND', 'project']];
    return typeof code === 'string' ? table.find(([prefix]) => code.startsWith(prefix))?.[1] ?? null : null;
};
