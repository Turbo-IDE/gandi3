/** Offline and browser guides share this executable cookbook; query blocks for exact installed schema. */
export const projectGuides = {
    project: `The project is a virtual source tree, not the host filesystem. Decide the structure first: which sprites exist, which group each belongs to, and what each one does by itself (guide organize). For what to write and which skeleton to copy for a given task, start from the index in guide examples.
Before planning substantial work read guide development, recommended-extensions, organization and layout. Prefer applicable native engine capabilities, focused folders/pages, named code frames, persistent comments and readable multi-column script positions; do not build the whole game in one main.js stack. guide project-settings describes enhancement/HQ options and the current lack of a settings API.
1. Discover: files --kind sprite lists the scene and stage paths of every loaded scene; use the scene segment exactly as listed (a project with several scenes: guide scenes). files leaves out rig files (collision, emitter and light sections, hundreds in a big project) and prints a hint on stderr; add --include-rig (or --kind rig) to list them.
2. Create a sprite: write_file({ref:"/<scene segment>/Hero/sprite.json",content:'{"name":"Hero","x":0,"y":0}',baseRev:null}). No costume gives a red square; optional costumes:[{name:"idle",svg:"<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"20\\" height=\\"20\\"><rect width=\\"20\\" height=\\"20\\" fill=\\"red\\"/></svg>"}]. The scene segment can be any loaded scene (the one the human is editing does not change); /全局~shared/Hero/sprite.json creates a cross-scene sprite (guide scenes). The returned canonical path carries a ~id suffix: list files again for its main.js and variables.json.
3. Put sprites in function groups. An editor sprite folder is the part of the name before "//": "UI//Dialog" is sprite Dialog in folder UI, "战斗//Bullet" is Bullet in folder 战斗. Renaming is moving: read sprite.json, change "name" to "UI//Dialog", write it back at that rev, then list files again (the path changes). A new sprite can be created with its group directly: sprite.json {"name":"UI//Dialog"} (the // appears once with text on both sides; any other / or \\ in a name is rejected). Use // when writing; a single / is only read for old projects. Group names are short nouns by role (UI, 战斗, 敌人, 场景, 音效), sprite names say what it is (Dialog, Bullet, Slime).
4. Every sprite's own behavior goes in its own main.js. The page already exists: read it for the rev and write at that rev (replacing an empty one is normal). Do not leave main.js empty and move everything into new pages.
   Hero/main.js (complete and runnable):
   when.flagclicked(() => {
       motion.gotoxy(0, 0);
       while (true) {
           if (sensing.keypressed("right arrow")) { motion.changexby(5); looks.nextcostume(); }
           if (sensing.keypressed("left arrow")) { motion.changexby(-5); looks.nextcostume(); }
           wait(0.05);
       }
   });
   Only scripts that start with an event hat (when.flagclicked, when.keypressed, when.broadcastreceived, control.start_as_clone ...) ever run; looks.say("hi") alone on a page does nothing.
   The DSL is JavaScript-flavoured (if / else if / while / for / repeat(n, () => {}) / score += 1 / L.push(v) / template strings; guide syntax lists it and its traps) but is never executed: it compiles to blocks. It is lossless in both directions, so the text you read from a page is the same grammar you write back: read, edit, write at that rev, no translation step. Commands that are not control flow or data stay category.block(...).
5. Who writes what: a sprite's own movement, costumes and reactions live in its own main.js. Flow across sprites (title to level to game over, spawning waves) lives in a coordinator sprite such as Director, talking through broadcasts. Logic shared by everything (score, lives, global variables, broadcasts) lives on the Stage main.js. Procedures are per target; shared blocks go in a MODULE (guide procedures).
   Director/main.js (flow through broadcasts):
   const level = stage.variable("level", 1);
   const levelStart = broadcast("levelStart");
   when.flagclicked(() => { level = 1; event.broadcast(levelStart); });
   when.broadcastreceived(levelStart, () => { looks.say("level " + level); });
6. Pages: write another page when a sprite's main.js passes roughly 150 lines or holds a separable concern: write_file({ref:"<canonical sprite folder>/battle/logic.js",content:"<scripts with hats>",baseRev:null}) creates the page and its folders; a path ending / creates an empty page folder. Pages of one sprite share its variables and procedures. Use folders by concern (battle/, ui/, init/), not one page per script.
7. Top-level scripts without @at are laid out automatically when written (related scripts grouped, a define next to its callers, broadcast senders next to receivers); do not hand-write @at coordinates unless a script must stay at a fixed position. To tidy pages that already exist: gandi arrange [PAGE|SPRITE] [--dry-run] [--lost-only] [--undo]. No argument arranges the whole project, --dry-run only reports the plan, --lost-only moves just scripts piled on the same coordinates, --undo restores the last arrangement (in the editor it is one undo step).
8. Data safety (the few rules that matter): write existing files only at the rev you read (baseRev:null only creates); never overwrite a file using a partial read (offset/limit); on E_CONFLICT read details.changed and actualRev, re-read, merge, write again. Updating an existing procedure page: write in place with its base-rev. Deleting and recreating a define page changes parameter ids and callers lose their arguments.
9. Costumes: an SVG's rotation center is the canvas center and transparent margins are not cropped, so draw the shape centered on its canvas. Deleting: gandi rm PATH... --confirm (without --confirm it only previews; a deleted thing does NOT come back with undo_turn, only with the restore point that rm saves first: gandi restore apply ID; apply_patch "*** Delete File: PATH" is the same operation, and write_file cannot delete). A sprite: its directory path ending in / (or its sprite.json; costumes, sounds and pages go with it). A costume or a sound: that file (a sprite's last costume cannot be deleted; blocks that still name a deleted costume or sound are reported as warnings in the result). A block page: its file (a sprite's root page cannot). A page folder: its path ending in /. A variable: remove its entry from variables.json (guide variables). A scene: gandi scenes delete. Variables and lists: guide variables; declaring an existing name never resets its value, so initialize in when.flagclicked.
10. Targeted replacements: edit REF --edits-file edits.json --base-rev REV --dry-run, then the same without --dry-run. edits.json is {"edits":[{"oldText":"exact source","newText":"replacement","replaceAll":false}]}; absent text fails, ambiguous text fails unless replaceAll:true. Preview is readonly and needs no binding.
11. Performance: Gandi 3 runs projects compiled by default and clones are cheap, so use them freely (bullets, particles, enemies, tiles, up to thousands; raise the default cap of 300 clones with gandi settings --set maxClones=unlimited) and do not save performance the way original Scratch needs; build first, measure, then fix only what measurement shows (guide performance). Verify with real inputs and state (guide testing); check is readonly. Blocks that yield a frame and loops that need @warp: guide timing. Export: export --output LOCAL.sb3, or File > Save to computer in the editor; inspect the manifest and warnings. Limits: the archive may be 8 MiB compressed (--max-bytes) and 256 MiB unpacked; beyond that the export fails with E_EXPORT_SIZE.
Shell notes: several agents on one machine share GANDI_CLI_HOME with a distinct GANDI_CLI_PROFILE each; a profile isolates only the binding and selected editor, not the pairing credentials. Git Bash rewrites arguments that start with / into Windows paths: set MSYS_NO_PATHCONV=1 before running gandi with refs like /scene/Hero/sprite.json.`,
    organize: `Structure that stays readable, in three levels.
Sprites: group by function with the folder part of the name ("//"): UI//Dialog, UI//DialogText, UI//Portrait, UI//MenuText; 战斗//Bullet, 战斗//Explosion; 敌人//Slime, 敌人//Bat; 场景//Door. Related sprites that would otherwise sit loose in one flat list (a dialog box and its text and portrait, every enemy kind, all HUD pieces) belong together. Rename a sprite by rewriting its sprite.json name; renaming moves it, then list files again for the new path. Keep a handful of top-level singletons without a folder (Hero, Director).
When to make a sprite: it has its own look, position or lifecycle (a visible thing, or a clone parent like Bullet). Pure logic with no look belongs on the Stage or a Director sprite, not in a new invisible sprite per rule. Several instances of one thing are one sprite plus clones, not Enemy1, Enemy2, Enemy3; clones are cheap in Gandi 3 (thousands are fine), so use them for bullets, particles, enemies and tiles without rationing (guide performance). Splitting into as many sprites and pages as the design needs costs nothing at run time.
Scenes versus groups: a scene is a stage with its own cast, so it carries flow and levels (menu, level 1, boss, results; guide scenes); a sprite group carries things of one kind inside a scene (all enemies, all HUD pieces). Do not make a scene per enemy type or a sprite group per level; one stage with several casts is several scenes.
Where code goes: own behavior in the sprite's own main.js; cross-sprite flow in Director through broadcasts; shared state and common helpers on the Stage; reusable custom blocks in a MODULE.
Pages: main.js keeps the entry scripts (green flag, key handlers, receive hats). Split a concern into a page when main.js grows past about 150 lines or a block of scripts has one job, named by that job inside a folder: battle/attack.js, ui/hud.js, init/reset.js. Procedures and variables are shared by all pages of the sprite. A page needs event hats to do anything.
Layout: top-level scripts without @at are arranged automatically on write (grouped by relation, not in write order), so leave @at off unless a position matters. To keep a position fixed, write @at: an explicit @at is never moved by automatic layout. To tidy existing pages: gandi arrange [PAGE|SPRITE] [--dry-run] [--lost-only] [--undo]; the editor's Clean up Blocks command (整理积木) lays out the same way. Frames group related scripts on a page (guide frames); use them to label sections, not as loops.
Review checklist before finishing: no loose sprites that belong to a group; no sprite whose main.js is empty while its behavior sits elsewhere; one owner per variable; broadcasts named by event (enemyDied, levelStart).`,
    scenes: `Multiple scenes. A scene is a complete small project with its own stage, sprites, scripts, costumes, sounds and scene variables. One scene is normal; split when parts of the game have different casts (menu, level 1, level 2, results) so no sprite has to ask "should I exist in this level?". Scenes manage flow and levels; sprite groups ("UI//", "敌人//", guide organize) manage things of one kind inside a scene. Everything below is implemented; the skeletons are compiled with the real compiler, so run them and read the result rather than assuming the flow.
1. Concepts: four independent things.
- Presence of a scene: unloaded (only a snapshot; only its scene.json is in the file tree) | loading | dormant (in memory, no threads, not on stage) | live (running, maybe paused).
- Foreground: the one live scene whose stage is drawn. A live scene in the background keeps running scripts and sounds, but has no drawables, no pen layer, no monitors and by default no keyboard (set_input / the block "scene responds to key presses"). So a background scene is for logic, timers, scores, saving and music; anything that must be SEEN belongs in the foreground scene or in a cross-scene sprite.
- Editing scene: what the HUMAN has open in the editor. It is not yours to switch: every file works in any loaded scene by path. scene_edit edit moves the user's view; avoid it.
- Entry scene: where the green flag starts (run greenFlag:false keeps the saved foreground instead).
Cross-scene sprites (scene_edit set_sprite_scenes with "*") are global singletons shared by all scenes, listed under /全局~shared/, and unaffected by pausing, stopping or unloading any scene: a music player, the player's persistent data.
Variables: global (one value shared by every scene; the DSL stage.variable declaration makes this), scene (exists only in its scene; other scenes do not have it at all, it is not 0), sprite (sprite.variable). Broadcasts and cloud variables are always global; lists and ordinary variables can be made scene variables (or sprite variables) with set-variable-scope below.
2. See the whole picture and paths. gandi scenes (list_scenes) returns every scene (id, name, ref, path, order, isEntry, isForeground, isEditing, state, paused, receivesInput, threadCount), its sprites, sharedSprites, entry/editing/foreground. ref is what goes in front of the colon in an assertion or setup name: the scene name when it is unique and plain, otherwise a QUOTED id prefix. Paths are /<scene name>~<id6>/<sprite>~<id6>/... and cross-scene sprites are /全局~shared/<sprite>~<id6>/...; take them from files. The ~id after a name may be left out when the name is unique at that level (/Level1/Hero/main.js); never invent an id, and results always show the full path. Each scene has scene.json (kind scene): name, order and isEntry:true are writable (undo_turn can undo those writes). Reading or writing content files of an unloaded scene fails E_SCENE_UNLOADED: it must be loaded in the editor project first (scene_runtime load with runner host-stage and confirmHostStage:true; that changes the project the user is looking at; foreground and editing scene stay, the scene becomes loaded in the editor. A plain load only affects the background runner, a separate VM, so the editor files stay unreadable). Creating a costume or sound for a sprite of a dormant scene fails E_SCENE_DORMANT (start the scene, or create it in a running scene and move the sprite).
3. Manage scenes (needs gandi bind; the first change of an AI turn saves a restore point BEFORE it runs, and when that save fails nothing runs: E_RESTORE_POINT_FAILED): gandi scenes create --name N [--copy-from S] | rename --scene S --name N | duplicate --scene S [--name N] | delete --scene S | reorder --scene S --index N | set-entry --scene S | move-sprite --sprite X --scene S | copy-sprite --sprite X --scene S | set-sprite-scenes --sprite X --scenes '*'|none|A,B | set-variable-scope --variable V --scope scene|global|local [--scene S] [--sprite X]. scene is a name, a full id or an id prefix; ambiguous -> E_SCENE_AMBIGUOUS. Rules:
- delete and a variable scope change that has impact only report what would happen until you repeat them with --confirm (delete lists sprites, blocks, scene-switch references; sprites go to the recycle bin first, in loaded and dormant scenes alike; one that cannot be exported (every sprite of an unloaded scene) is listed in notRecycled and the dry run already warns about it, then only the restore point can bring it back; deleting the entry scene hands the entry to the first LOADED remaining scene (entrySceneMovesTo in the dry run; E_SCENE_ENTRY_STATE when none is loaded, load one first); the last scene cannot be deleted, E_SCENE_LAST; in a collaboration room delete needs edit.scenes, edit.sprites and edit.blocks). Scene names are at most 64 characters with no line breaks (E_SCENE_NAME); create returns the name actually used. set-variable-scope: "scene" keeps the variable only in the scene given by --scene (default: the one being edited) and removes it from the others, "global" keeps that scene's value for everyone, "local" needs --sprite; a name used by several sprites is E_AMBIGUOUS_VARIABLE: pass the id.
- Renamed, moved or deleted directories come back as pathMap {old: new|null}: use the new paths afterwards, do not rebuild them from memory.
- undo_turn does not undo scene operations (E_UNDO_SCENE_OPS): list_turns shows the turn's restorePoint, use restore. restore replaces the whole project and is refused in a collaboration room (E_COLLAB; there, revert by hand in the editor or ask the room owner). A scene operation that is rejected or fails before touching the project is not registered, so it does not block undo_turn.
- A sprite name is unique inside ONE scene, and the cross-scene sprites that scene shows count: with a cross-scene Hud, another sprite named Hud in any scene is a duplicate. Creating, move-sprite and copy-sprite all enforce this by adding a number suffix and say so in the result (renamed {from, to}); read the returned name instead of assuming. The same name in two different scenes is normal for ordinary sprites (see state/assert below for qualification).
- New sprites: write <scene dir>/<Name>/sprite.json at baseRev null in any loaded scene; /全局~shared/<Name>/sprite.json creates a cross-scene sprite.
4. Run and test (the runner only; it never changes the project): gandi run --scene 第二关 --background HUD,音乐 --scenes. --scene is the starting scene (flag pressed there, entry scene when absent), --background starts those scenes before frame 0 (they get their own "when scene starts" but no green flag), --scenes adds the scenes table to the result. greenFlag:false presses nothing and keeps the foreground scene the project was saved with (startedScene in the result says which). gandi state --scene 第二关 --scenes reads another scene (dormant ones are readable, unloaded is E_SCENE_UNLOADED); a sprite name present in several scenes needs the scene or the call fails E_AMBIGUOUS_SPRITE. Assertions and setup take a scene qualifier: assert --json '{"checks":["第二关:Hero.x > 0","\\"第二 关\\":score == 3"]}' (quote names with spaces or colons; a scene id prefix must be quoted too because ids can contain ":", e.g. "ab:cd1":Hero.x > 0, and inside --json each quote is written as \\"; use the ref field from gandi scenes); setup {"variables":{"Main:score":99},"sprites":{"第二关:Hero":{"x":0}},"broadcast":"第二 关:go"} or {"scene":"第二关","variables":{"level":4}}; unqualified names mean the foreground (setup: the starting scene). gandi view --scene 第二关 --output a.png shows it temporarily, then restores; it clears the pen layer (penLayerCleared). Saved test suites accept run.scene, run.background, run.scenes and setup[].scene.
Runner scene control: gandi scene start|stop|show|pause|resume|load|unload|switch|restart|unload-idle|input SCENE. It only changes runner state; advance frames with run greenFlag:false. start runs in the background (--foreground also shows it) and takes NO parameters (E_SCENE_PARAMS): parameters only go with switch and restart (--params '{"关卡":3}'). show changes the foreground and the old scene keeps running; switch = stop old + start new + show. pause is silence, resume does not continue sounds. unload refuses the foreground scene (E_SCENE_UNLOAD_FOREGROUND), the entry scene (E_SCENE_UNLOAD_ENTRY) and a loading one (E_SCENE_LOADING); on host-stage also the scene open in the editor (E_SCENE_UNLOAD_EDITING). The checks run in that order, and scene_edit / scene_runtime report the same codes. The default runner is the background one; host-stage changes the stage the user is looking at and is refused (E_SCENE_HOST_STAGE) unless you pass --confirm-host-stage.
5. DSL for scenes. The scene menu takes the scene NAME; the compiler stores its id, so renaming a scene never breaks placed blocks, and a name that matches no scene is rejected (E_UNKNOWN_SCENE with "did you mean", ambiguous names E_SCENE_AMBIGUOUS). Use "" for "any scene" in whenEnteredFrom. Blocks (gandi blocks scene lists them all):
- Flow: gandiScene.whenSceneStarts(() => {}), whenSceneEnds (runs before the switch, at most 3 s: save things there), switchTo("第二关"), goBack(), restart() (does not run whenSceneEnds), currentScene(), isCurrent("X"), previousScene(), entryScene(), sceneCount(), sceneNameAt(n) (from 1), sceneExists("X").
- Parameters: gandiScene.switchToWithParams("第二关", {关卡: 3}) (up to 12 pairs; [["key", value], ...] when a key is not a plain identifier), and the hat gandiScene.whenSceneStartsWithParams((关卡) => {...}): every callback parameter is an oval whose name is the parameter name, usable in the body, not assignable. Also gandiScene.getParam("关卡"), hasParam("关卡") (tells "not passed" from "passed empty"), setParam("k", v) (staged for the NEXT switch), clearParams() (only drops staged ones), whenEnteredFrom("菜单", () => {}).
- Messages: broadcastTo("场景", "消息") (queued if the target is dormant), broadcastAll("消息"), sendToScene("场景", "消息", data) with the hat whenSceneMessage("消息", (DATA) => {...}) (the target must be running, not dormant, not paused; the single parameter keeps its real name DATA). Plain broadcasts and global variables/lists are shared by all scenes.
- Parallel: runScene("X"), runScenes(["A", "B"]) (1 to 16 scenes; the block starts with 2 slots), stopScene, pauseScene, resumeScene, showScene (old scene keeps running; switchTo stops it), setSceneInput("X", "on"), sceneIsRunning("X"), runningSceneCount(), sceneState("X").
- Load on demand: loadSceneThen("X", () => {...}) (waits until loaded, runs the body), preload("X") (waits), preloadScenes(["A", "B"]) (does not wait), isSceneLoaded("X"), unloadScene("X"), unloadScenes(["A", "B"]) (1 to 16 scenes), unloadIdleScenes() (dormant, no threads, not foreground, not entry). The foreground and entry scenes are skipped: nothing throws and a warning goes to the log (read_logs). In the editor toolbox setSceneInput, unloadScene, unloadScenes and unloadIdleScenes are stage-only blocks: drag them into the STAGE's scripts, so put them in the stage page (the compiler and the runner do not enforce this, the toolbox does).
6. Design patterns (every skeleton below compiles with the real compiler and prints back to the same text). Name pages by the scene they live in.
Pattern A, menu / levels / results. Entry scene 菜单, then 第一关, 结算. Each scene has its own Director sprite; the data that crosses scenes is passed as parameters or global variables.
   菜单/Director/main.js:
       const level = stage.variable("level", 1);
       when.keypressed("space", () => {
           level = 1;
           gandiScene.switchToWithParams("第一关", {关卡: level});
       });
   第一关/Director/main.js:
       const score = stage.variable("score", 0);
       gandiScene.whenSceneStartsWithParams((关卡) => {
           score = 0;
           looks.say("第 " + 关卡 + " 关");
           while (true) {
               if (score >= 10) { gandiScene.switchToWithParams("结算", {分数: score}); }
               wait(0.1);
           }
       });
   结算/Director/main.js:
       gandiScene.whenSceneStartsWithParams((分数) => {
           looks.say("得分 " + 分数);
           wait(2);
           gandiScene.switchTo("菜单");
       });
Pattern B, background scenes for logic and sound (no picture; guide above). A scene 音乐 plays, a scene 存档 keeps the best score; the foreground scene starts them and talks to them with data messages (they must be running to receive).
   菜单/Director/main.js:
       when.flagclicked(() => { gandiScene.runScenes(["音乐", "存档"]); });
   音乐/Director/main.js:
       gandiScene.whenSceneStarts(() => { sound.playuntildone("bgm"); });
   存档/Director/main.js:
       const best = stage.variable("最高分", 0);
       gandiScene.whenSceneMessage("提交分数", (分) => { if (分 > best) { best = 分; } });
   第一关/Director/main.js:
       const score = stage.variable("score", 0);
       when.keypressed("s", () => { gandiScene.sendToScene("存档", "提交分数", score); });
   Note the green flag stops background scenes: start them from a flag script after it, as above. Test it: gandi run --background 音乐,存档 --scenes then assert "存档:最高分 >= 0".
Pattern C, load a big level on demand and unload it when leaving. Switch only after loading; unload what is idle when the level ends.
   第二关/Director/main.js:
       when.keypressed("n", () => {
           gandiScene.loadSceneThen("第三关", () => { gandiScene.switchTo("第三关"); });
       });
       when.keypressed("p", () => { gandiScene.preloadScenes(["第二关", "第三关"]); });
   第二关/stage/main.js:
       gandiScene.whenSceneEnds(() => { gandiScene.unloadIdleScenes(); });
   (unloadIdleScenes is stage-only in the editor toolbox, so it lives in the stage page; the switch and load blocks work in any sprite.)
   Unloading frees textures, decoded audio and block graphs, never saved bytes: the project keeps every scene. From the CLI: gandi scene load 第三关, gandi scene unload-idle.
Pattern D, pass data between scenes. Pairs ride along with switchToWithParams; setParam stages pairs for the next plain switchTo; the target reads them in the hat, with getParam, or reacts to who sent it.
   第二关/Director/main.js:
       gandiScene.whenEnteredFrom("菜单", () => { looks.say("from the menu"); });
       when.keypressed("d", () => { gandiScene.setParam("难度", 2); gandiScene.switchTo("第一关"); });
       when.keypressed("e", () => {
           if (gandiScene.hasParam("难度")) { looks.say(gandiScene.getParam("难度")); }
           gandiScene.clearParams();
       });
   Test it: gandi scene switch 第一关 --params '{"关卡":3}' then run --json '{"frames":2,"greenFlag":false}' and state --scene 第一关.
Pattern E, a cross-scene sprite as a global singleton (player data, music player). Make it once: gandi scenes set-sprite-scenes --sprite Player --scenes '*' (or create /全局~shared/Player/sprite.json). It exists in every scene with one position, costume and set of variables, and keeps running when scenes are paused, stopped or unloaded; give it its own main.js with the behavior that must survive scene changes, and keep per-level logic in scene sprites. Use gandi scenes to see sharedSprites, and qualify nothing: its name is unique across scenes.
Pattern F, which variable scope. Needed in many scenes (score, lives, level, settings): global, declared once with stage.variable and then used by name everywhere. Only meaningful inside one scene (level timer, spawn counter): make it a scene variable so it is simply absent elsewhere: declare it, then gandi scenes set-variable-scope --variable 关卡计时 --scope scene --scene 第一关, read the dry run, repeat with --confirm. Belongs to one sprite and its clones: sprite.variable. Variables that already exist are used by name without a declaration; a name that exists as both a sprite and a global variable is E_AMBIGUOUS_VAR (declare the one you mean).
Pattern G, a multi-scene smoke test (save with write_file at /自动化/tests/Smoke.json baseRev null; validate first with test-check). Each case starts from a fresh runner.
   Suite /自动化/tests/Smoke.json:
       {"version":1,"name":"Smoke","cases":[
       {"name":"menu to level","run":{"frames":30,"scenes":true,"inputs":[{"frame":2,"key":"space"}]},"checks":["第一关:score == 0"]},
       {"name":"start level 2 directly","run":{"frames":20,"scene":"第二关","setup":[{"scene":"第二关","variables":{"level":4}}]},"checks":["\\"第二关\\":level == 4"]},
       {"name":"background music","run":{"frames":30,"background":["音乐","存档"]},"checks":["存档:最高分 >= 0"]}]}
Checklist: scenes named by role; entry scene is the menu or boot scene; shared state is global or a cross-scene sprite; background scenes have no picture; run --scenes and assert with scene qualifiers prove the flow; switching scenes in a tight loop slows the editor.`,
    'data-structures': `Objects, lists and sets inside Scratch variables (extension "Advanced Data Structures", moreDataTypes). Rule of thumb: when the data has structure (inventory, save data, config, level data, entity tables), keep it in one object or list variable instead of many variables or Scratch lists; the values are native JavaScript objects, so reads and writes are fast. Install the extension first: reading or writing a page that uses it installs a missing extension (guide extensions). Without the extension none of the sugar below is enabled and the normal syntax is unchanged; writing sugar into a project that lacks it is E_MDT_MISSING ("install moreDataTypes", id test.moreDataTypes for the market-only parts), never "no extension called store". Blocks print as this text and the text compiles back to the same blocks (lossless); blocks that cannot be written as sugar stay in block form.
Two versions with different ids and block sets. The sugar follows the id installed in the project, so the same text compiles to different opcode prefixes:
- moreDataTypes (old/online, 57 blocks): opcodes moreDataTypes_xxx.
- test.moreDataTypes (marketplace "v1.6.x", 87 blocks): opcodes test.moreDataTypes_xxx; adds sets, for...of, callback methods and extra functions.
Market-only sugar is rejected by the old version: new Set(), isSet, Set.union/intersection/difference, for...of, L.map/reduce/some/every/find/findLast/filter/findIndex/L.sort(cb), list(n, fn), equivalent, merge, flat, findByProp, findIndexByProp, splitToObj, joinObj, getPath, jsonPath, ads.negativeIndex (the method and function forms report E_MDT_MISSING naming test.moreDataTypes; new Set() and for...of report E_JS_EXPR / E_UNSUPPORTED). With both versions installed only the first recognised one takes part in the sugar. Check which one is installed with gandi blocks moreDataTypes.
Sugar cheat sheet (full tables with every opcode: docs/features/more-data-types-dsl.md; gandi blocks QUERY shows an example per block):
- Create: {} [] {a: 1, b: [1, 2]} (all-literal values parse as JSON and keep number/boolean types); {a: x, b: 1} and [x, 1] with variables or expressions; list(3, 0) is 3 items of 0 and list([3, 4], 0) a 3 by 4 grid; JSON.parse(s), JSON.stringify(x); clone(o) shallow copy, structuredClone(o) deep copy.
- Read/write: o.k, o["a b"], o[k], o.a.b[2].c; o.k = v; o.k += n, o.k -= n, o.k++; delete o.k; "k" in o or o.has("k"); size(o); Object.keys/values/entries(o); keyAt(o, i), valueAt(o, i); pick(o, keys); Object.assign(o, other) merges other into o; o.clear(); typeof x ("list", "object", "string", "number", "boolean"); Array.isArray(x), isObject(x), isObjectOrList(x); same(a, b) is the same object.
- Lists: L.push(v), L.pushUnique(v), L.removeValue(v), L.insert(i, v), L.indexOf(v), L.lastIndexOf(v), L.nthIndexOf(v, n), L.pop(), L.pop(i), L.range(a, b), L.join(s), text.split(s), a.concat(b), a.union(b), a.intersection(b), a.difference(b), L.sort(), L.sortDesc(), L.reverse(), L.shuffle(), L.dedupe(), L.sortBy("prop"), L.sortByDesc("prop").
- Temporary data (memory only, not saved): store.set("k", v), store.add("k", n), store.get("k"), store.has("k"), store.names(), store.delete("k"), store.clear().
- Settings commands: ads.autoCreate(true), ads.indexStart(1), ads.allowJSON(false), ads.showPrefix(false), ads.caseSensitive(true). They are global side effects, stored in a config comment on the stage, saved with the project and applied to every script (a compile note says so). In compiled mode the key base of a for...of loop is fixed when the script is compiled, so ads.indexStart(0) inside the same script does not change that loop's keys (lambda blocks such as map follow the setting).
- Market only: new Set(), new Set([1, "a"]), new Set(L); s.add(x), s.delete(x), s.has(x), size(s); for (const [k, v] of Object.entries(o)) {...}, for (const item of L) {...}; L.map((item, index) => expr), L.reduce((acc, item) => expr, init), L.some/every/find/findLast/filter/findIndex/findLastIndex/findIndexes((item, index) => cond), L.sort((a, b) => number), list(5, (index) => expr); equivalent(a, b) deep equality; merge(a, b, ...) new list/set/object (objects: later wins); L.flat(depth); L.findByProp("p", v); getPath(o, ["a", "b"]); jsonPath(o, "$..price").
Indexes start at 1 and negative ones count from the end (L[-1] is the last item); a literal 0 on a Scratch list or in insert(0, v) reads nothing and warns W_INDEX_FROM_ONE (not after ads.indexStart(0) earlier in the text); o[0] on an object is the key "0" and is not warned. range(a, b) includes BOTH ends and -1 means "to the end" (not JavaScript slice). L.removeValue(v) removes the first item equal to v.
A Scratch list (sprite.list) supports only push, insert, remove (by position), clear, includes, indexOf, length and L[i]. Every other sugar on it (L.sort(), L.join(), L.pop(), L.range(), size(L), delete L[i], Object.keys(L), typeof L, "k" in L, for...of over L ...) is E_MDT_RECEIVER: the extension would read the list as a temporary-data name and silently do nothing. To use them, read the Scratch list as an object list with the block form o = moreDataTypes.getScratchList("L") (it returns the list itself: o.sort() and o.push(x) change the Scratch list in place; market id test.moreDataTypes.getScratchList("L")), or keep the data in an object list from the start.
A variable (declared in the text or already in the project) named store, ads, JSON, Object, Array or Set hides that helper: store.set(...) is E_MDT_SHADOWED (the fix names the block form moreDataTypes.setTempData(...), or rename the variable); store.has / store.clear then read as methods of the variable.
Traps (all measured; read them before writing):
- An object or list as a condition is always true, and the condition slot rejects it (E_SLOT_TYPE). Test size(x) > 0 or o.has("k"); o != 0 is NOT a fix (always true for an object or list, even {} and []).
- == on objects compares JSON text, case-insensitively, not references; same(a, b) compares references (=== is a case-sensitive VALUE comparison, not identity). == {} warns W_MDT_EQ.
- .length does not work on objects or lists (at run time it is the length of the JSON text): use size(x). W_MDT_LENGTH is only given when the receiver is clearly an object or list (Object.keys(o).length, JSON.parse(s).length, [1, 2].length); o.items.length has no type information (it may be a string), so it is not warned.
- Missing properties read as "" (null cannot be stored or compared; o.k = null, {a: null} and [null] are all E_MDT_NULL). Use o.has("k") or o.k == "". A JSON text typed into a block that contains null is stored (read back as "", counted by size) and prints as JSON.parse("..."). A number that is not finite (1e400) in a {...} / [...] literal is E_MDT_NUMBER (JSON would turn it into null): assign it afterwards (o.k = 1e400).
- Auto-create is OFF by default: o.a.b = 1 silently does nothing when o.a does not exist. Create the parents yourself, or ads.autoCreate(true) (global).
- Numbers differ between the two run modes (measured on both extension versions). A number literal in the DSL is compiled as 0 + n (an operator block), so o.hp = 100 and 0 + n store a real number in BOTH modes. Everything else:
    interpreter: n = 7 holds the TEXT "7" and {a: n} / o.b = n store text; typeof "5" is "string"; same("5", 5) is false; o.k = "5", o.push("5"), store.set("k", "5") store text; JSON.parse("5") and JSON.parse(n) give 5.
    compiled (the default mode of a project): the compiler knows constants, so n = 7 then {a: n} / o.b = n store the NUMBER 7 (typeof n is "number"), and a numeric text constant becomes a number: o.k = "5", o.push("5"), store.set("k", "5"), typeof "5" is "number", same("5", 5) is true. JSON.parse of a numeric constant returns "" (empty text): JSON.parse(n) with n = 5 in both versions, JSON.parse("5") in moreDataTypes (the market version accepts the literal "5").
  To keep numeric text as text in both modes: put it inside a {...} or [...] literal ({k: "5"}, all-literal literals are JSON) or join it (o.k = "5" + ""). o.k = "5" cannot store text when compiled. Keys are always text (o[1] and o["1"] are the same key); the engine moves integer-like keys to the front when the object is used at run time (o = {"2": "b", "1": "a"} serialises as {"1":"a","2":"b"}), only the blocks keep the writing order.
- Objects and lists are references: p = o; p.x = 2 changes o too, and a clone copies the variable's value, which is the same reference. Copy with clone(o) (shallow) or structuredClone(o) (deep); do it in the clone's own script.
- L.indexOf(v, n) is E_MDT_INDEXOF: the second argument of the block is "which occurrence", not a start position (nthIndexOf(v, n)); indexOf(v) is the first occurrence, lastIndexOf(v) the last; missing is 0; nthIndexOf(v, 0) always returns the first position (W_MDT_INDEXOF_ZERO).
- o.s += "x" is numeric add (E_MDT_ADD_TEXT): assign a text join instead. o.k *= 2 is E_JS_EXPR: write o.k = o.k * 2. A string literal receiver "cfg".k is a temporary-data name, not text (E_MDT_RECEIVER): store.get("cfg").k. A variable whose value equals a temporary-data name is read as that data. With allowJSON on (default) text that looks like JSON is read as an object.
- Saving: an object in a variable is written to the project as the string "<SafeObject> {...}". Opened without the extension it is just a string. Temporary data (store.*) is not saved at all. For data that must survive, keep it in variables, and JSON.stringify it into a plain text variable when other tools must read the file.
- Market only: break; and continue; inside for...of are ignored in compiled mode (W_FOREACH_BREAK): wrap the rest in an if. Set.union/intersection/difference always return an empty set in compiled mode: use merge(a, b) for the union of two sets (intersection/difference: loop and add). s.has(2) differs between compiled and interpreted (compiled passes a number): write s.has(1 + 1) or put it in a variable first. List methods on a set are wrong (s.pop(), s.union([...]) throw "list.splice is not a function" / "list1.concat is not a function" when compiled and return empty text interpreted); a set takes add, delete, has, size, typeof, Set.union/intersection/difference, merge and for...of. reduce on an object adds its values and map on an object gives []; sort and the other callbacks are for lists. JSON.stringify(set) is {}: JSON.stringify(merge([], s)). jsonPath needs a library the extension loads from unpkg at start-up; offline it returns "". Callbacks need the extension's compile support (extension setting "compile optimisation", on by default), otherwise the callback blocks do nothing in compiled mode.
- An object literal as the first argument of a block call is read as named arguments (E_UNKNOWN_ARG): wrap it, looks.say(({a: 1})). x[i] on a variable is a property access, not a letter: operator.letter_of(i, x).
Callback parameters (hat parameters, C-shaped blocks such as for...of, and lambda blocks such as map share one rule): the callback is always the LAST argument; parameters bind the block's parameter slots in order and are visible only inside the callback body (never assigned: E_ASSIGN_PARAM; outside the body E_UNKNOWN_VAR). Lambda blocks (map, reduce, some, every, find*, filter, sort, list(n, fn)) take an expression body (item) => expr; C blocks take a { } body; the wrong kind is E_SLOT_TYPE. An inner callback that rebinds the same reporter hides the outer one: item and index are the same block in every callback block, so using the outer item inside an inner callback is E_PARAM_SHADOWED (even when the inner callback names no parameter for that slot, e.g. reduce always defines index): copy it into a variable first. Only slots whose name can be renamed (rename:true, e.g. a hat oval) write the parameter name into the block; for the others the name is only a DSL alias and a re-read prints the block's own slot name.
Extension ids with dots or special characters: when every dot-separated segment and the block name are identifiers the block is a member chain, test.moreDataTypes.getNewSet(); otherwise ext["my-ext"].name() or ext["id"]["do-it"](). A project variable named like the root (test, ext) is renamed on print (test2). An extension that is not installed still parses; the block is E_UNKNOWN_BLOCK with the full opcode and the exact extension id in the fix (add_extension), so the host can install it. Ids that are JavaScript reserved words or DSL roots (if, null, class, when, call, Math, JSON, Object, store, ads, ext, stage ...) are always written ext["id"].name().
Skeletons (compiled with the real compiler and printed back unchanged; market- ones need test.moreDataTypes, the others compile with both versions; declare variables once, then use them by name):
   player-inventory.js:
       const player = stage.variable("player", 0);
       when.flagclicked(() => {
           player = { name: "Hero", hp: 100, gold: 0, items: [] };
           player.items.push("sword");
           player.items.pushUnique("potion");
           player.gold += 10;
           if (size(player.items) > 0) {
               looks.say(player.items.join(", "));
           }
           player.items.removeValue("sword");
           delete player.hp;
       });
   level-config.js:
       const level = stage.variable("level", 0);
       when.flagclicked(() => {
           level = { name: "forest", spawn: { x: -100, y: 50 }, enemies: [{ kind: "slime", hp: 3 }, { kind: "bat", hp: 1 }] };
           motion.gotoxy(level.spawn.x, level.spawn.y);
           looks.say(level.enemies[1].kind);
       });
   save-and-load.js:
       const player = stage.variable("player", 0);
       const saveText = stage.variable("saveText", 0);
       when.flagclicked(() => {
           player = { name: "Hero", level: 3, items: ["sword"] };
           saveText = JSON.stringify(player);
           store.set("lastSave", saveText);
           player = JSON.parse(saveText);
           looks.say(player.name);
       });
   entity-table.js:
       const template = stage.variable("template", 0);
       const mine = sprite.variable("mine", 0);
       when.flagclicked(() => {
           template = { hp: 3, speed: 2 };
           control.create_clone_of("_myself_");
       });
       control.start_as_clone(() => {
           mine = clone(template);
           mine.hp -= 1;
           looks.say(mine.hp);
       });
   market-sets-and-loops.js:
       const tags = stage.variable("tags", 0);
       const prices = stage.variable("prices", 0);
       const total = stage.variable("total", 0);
       when.flagclicked(() => {
           tags = new Set(["a", "b", "a"]);
           tags.add("c");
           tags = merge(tags, new Set(["d"]));
           looks.say(size(tags));
           prices = { apple: 3, pear: 5 };
           total = 0;
           for (const [name, price] of Object.entries(prices)) {
               total += price;
           }
       });
   market-callbacks.js:
       const nums = stage.variable("nums", 0);
       const doubled = stage.variable("doubled", 0);
       const big = stage.variable("big", 0);
       const sum = stage.variable("sum", 0);
       when.flagclicked(() => {
           nums = [3, 1, 4];
           doubled = nums.map((item, index) => item * 2);
           big = nums.filter((item) => item > 2);
           sum = nums.reduce((acc, item) => acc + item, 0);
       });
   market-dotted-id.js:
       const bag = stage.variable("bag", 0);
       when.flagclicked(() => {
           bag = test.moreDataTypes.getNewSet();
           test.moreDataTypes.addToSet(bag, "x");
           looks.say(test.moreDataTypes.sizeOfObject(bag));
       });
Checklist: extension installed (gandi blocks moreDataTypes); conditions use size() or has(); copies use clone(); numbers that must stay numbers are literals or expressions; no length, no ===, no null; save data checked by exporting and reopening; market-only sugar used only when test.moreDataTypes is installed.`,
    examples: `Complete examples and a task index. Read the index first: it says which guide and which skeleton to copy for what you are about to write. Every code block below was compiled with the real compiler, and printing it back and compiling that again gives the same text; the other guides hold the rules, this one shows them working together. Exact installed opcodes, fields and menus: gandi blocks QUERY (needs the editor; every block has a JavaScript-style example). Sprite names with a group ("战斗//Bullet") are used whole in menus and assertions.
1. Index: what you want to write -> where to look. Format: task -> guide TOPIC | skeletons to copy | the one thing to remember.
- New sprite, grouping it -> guide project | Hero/main.js | write sprite.json at baseRev null, group with "UI//Dialog" in the name (guide organize)
- A sprite's own behavior (move, react) -> guide project | Hero/main.js, Shooter 战斗//Player/main.js | one main.js per sprite, it must start with an event hat
- Flow across sprites (start, game over, waves) -> guide project | Director/main.js, Shooter Director/main.js | broadcasts name events; waitUntil ends the round
- Declare variables, lists, broadcasts -> guide variables | - | declare once with stage.variable / sprite.variable / sprite.list / broadcast, then use the name
- Conditions, loops, operators, math -> guide syntax | Shooter Director/main.js | for only counts a declared variable from 1; use repeat / while / repeatUntil otherwise
- Custom blocks (@warp, @reporter, return values) -> guide procedures | Shooter 敌人//Enemy/main.js | call it with the full template call["land %n"](1); loops inside a reporter need @warp (guide timing)
- Clones (bullets, enemies, particles) -> guide performance | Shooter 战斗//Bullet/main.js, entity-table.js | control.start_as_clone is the clone's script; end it with control.delete_this_clone()
- Events and broadcasts -> guide syntax | Shooter Director/main.js | when.keypressed, when.broadcastreceived(message, () => {}); a green flag stops background scenes
- Objects, lists, sets, temporary data -> guide data-structures | player-inventory.js, level-config.js, save-and-load.js, entity-table.js | conditions use size(x) > 0 or o.has("k"), copies use clone(o)
- Backpack and save data as one object -> guide examples | Backpack Player/items.js, Backpack Player/save.js | JSON.stringify for files, store.* is memory only
- Sets, for...of, map/filter/reduce (marketplace version) -> guide data-structures | market-sets-and-loops.js, market-callbacks.js, market-dotted-id.js | needs test.moreDataTypes; the callback is the last argument
- Counting loops and per-item loops -> guide examples | Market sets-and-callbacks.js | for (let i = 1; i <= n; i++) for numbers, for...of only with the marketplace extension
- Several scenes: menu, levels, results -> guide scenes | Pattern A | the entry scene starts the game, each scene has its own Director
- Passing data between scenes -> guide scenes | Pattern D | switchToWithParams("X", {level: 2}) and the hat whenSceneStartsWithParams((level) => {})
- Background scenes (music, logic) -> guide scenes | Pattern B | start them from a green flag script, they have no picture
- Loading a big scene on demand -> guide scenes | Pattern C | loadSceneThen, then switchTo; unloadIdleScenes lives in the stage page
- A sprite that survives every scene -> guide scenes | Pattern E | cross-scene sprites live in /全局~shared/ and keep their own variables
- Which variable scope -> guide scenes | Pattern F | global through stage.variable, one scene only through set-variable-scope
- Hats with parameters, expandable inputs -> guide syntax | Levels 关卡/Director/main.js | callback names are the oval names; groups are one object or array per group
- Pen, sound, music, camera, physics, any extension block -> guide extensions | - | gandi blocks WORD finds the block and its example; never guess opcodes
- Tests and assertions -> guide testing | Levels /自动化/tests/Levels.json | run --json {frames, inputs}, then assert; saved suites for regressions (guide assertions)
- Speed -> guide performance | - | build first, measure, fix only what the measurement shows
- Time and frames -> guide timing | - | wait and loops yield a frame; @warp does not
- Tidy layout -> gandi arrange | - | writes already arrange scripts without @at; gandi arrange --dry-run for the rest
- Comments, frames -> guide comments | - | /** text */ attaches to a block; plain // is dropped
2. Complete examples. Each is a small working piece; the labels are sprite and page. Create the sprites first (guide project), write each page at the rev you read, then run the checks under the example.
Example 1, shoot-em-up. Director runs the round, Player moves, Bullet is both the launcher (the hidden original) and the bullets (clones), Enemy spawns from the top. Variables score and lives are global; gameStart and gameOver are broadcasts. Sprites: Director, 战斗//Player, 战斗//Bullet, 敌人//Enemy. A sprite without a costume is a red square, which is enough to play.
   Shooter Director/main.js:
       const score = stage.variable("score", 0);
       const lives = stage.variable("lives", 3);
       const start = broadcast("gameStart");
       const over = broadcast("gameOver");
       when.flagclicked(() => {
           score = 0;
           lives = 3;
           event.broadcast(start);
           waitUntil(lives < 1);
           event.broadcast(over);
       });
       when.broadcastreceived(over, () => { looks.say("Game over, score " + score); });
   Shooter 战斗//Player/main.js:
       const lives = stage.variable("lives", 3);
       const start = broadcast("gameStart");
       const over = broadcast("gameOver");
       when.broadcastreceived(start, () => {
           motion.gotoxy(0, -140);
           looks.show();
           while (lives > 0) {
               if (sensing.keypressed("left arrow") && motion.xposition() > -220) { motion.changexby(-6); }
               if (sensing.keypressed("right arrow") && motion.xposition() < 220) { motion.changexby(6); }
           }
       });
       when.broadcastreceived(over, () => { looks.hide(); });
   Shooter 战斗//Bullet/main.js:
       const lives = stage.variable("lives", 3);
       const start = broadcast("gameStart");
       const over = broadcast("gameOver");
       const reload = sprite.variable("reload", 0);
       when.broadcastreceived(start, () => {
           looks.hide();
           reload = 0;
           while (lives > 0) {
               reload -= 1;
               if (sensing.keypressed("space") && reload <= 0) {
                   reload = 8;
                   motion.goto("战斗//Player");
                   control.create_clone_of("_myself_");
               }
           }
       });
       control.start_as_clone(() => {
           looks.show();
           repeatUntil(motion.yposition() > 170 || sensing.touchingobject("敌人//Enemy"), () => { motion.changeyby(10); });
           control.delete_this_clone();
       });
       when.broadcastreceived(over, () => { control.delete_this_clone(); });
   Shooter 敌人//Enemy/main.js:
       const score = stage.variable("score", 0);
       const lives = stage.variable("lives", 3);
       const start = broadcast("gameStart");
       const over = broadcast("gameOver");
       @warp
       define("land %n", (damage) => {
           lives -= damage;
           control.delete_this_clone();
       });
       @reporter
       define("spawn x", () => { return random(-200, 200); });
       when.broadcastreceived(start, () => {
           looks.hide();
           while (lives > 0) {
               control.create_clone_of("_myself_");
               wait(1);
           }
       });
       control.start_as_clone(() => {
           motion.gotoxy(call["spawn x"](), 170);
           looks.show();
           while (true) {
               motion.changeyby(-3);
               if (sensing.touchingobject("战斗//Bullet")) { score += 1; control.delete_this_clone(); }
               if (motion.yposition() < -150) { call["land %n"](1); }
           }
       });
       when.broadcastreceived(over, () => { control.delete_this_clone(); });
Why it is built this way: a clone of another sprite appears where that sprite is, so the Bullet original first moves to Player (motion.goto) and then clones itself. Clones receive broadcasts that happen while they exist, so gameOver cleans them up; gameStart fires before any clone exists. Every loop is while (lives > 0) or ends on a condition, so the round ends by itself.
Check it: gandi check REF --file page.js --strict-exit for each page, then gandi run --json '{"frames":60,"inputs":[{"frame":3,"key":"space","down":true},{"frame":50,"key":"space","down":false}]}' --strict-exit and gandi assert --json '{"checks":["lives == 3","战斗//Bullet.clones >= 1","敌人//Enemy.clones >= 1"]}' --strict-exit. Game over: gandi run --json '{"frames":10,"setup":[{"frame":5,"variables":{"lives":0}}]}' then gandi assert --json '{"checks":["Director.saying contains \\"Game over\\""]}' (setup is controlled state, report it as such).
Example 2, backpack and save data as one object (Advanced Data Structures; both versions compile this). The Stage creates player and Player edits it and saves it. Install the extension first (guide extensions): without it every line of sugar is E_MDT_MISSING.
   Backpack stage/main.js:
       const player = stage.variable("player", 0);
       when.flagclicked(() => {
           player = { name: "Hero", hp: 100, gold: 0, items: [], stats: { atk: 5, def: 2 } };
           store.set("hits", 0);
       });
   Backpack Player/items.js:
       const player = stage.variable("player", 0);
       @warp
       define("pickup %s", (item) => {
           player.items.pushUnique(item);
           player.gold += 5;
           store.add("pickups", 1);
       });
       @boolean
       define("owns %s", (item) => { return player.items.indexOf(item) > 0; });
       when.keypressed("e", () => {
           call["pickup %s"]("sword");
           if (call["owns %s"]("sword") && size(player.items) > 0) {
               player.stats.atk += 3;
               looks.say(player.items.join(", "));
           }
       });
       when.keypressed("u", () => {
           if (player.has("hp")) { player.hp -= 10; }
           player.items.removeValue("potion");
       });
   Backpack Player/save.js:
       const player = stage.variable("player", 0);
       const saveText = stage.variable("saveText", 0);
       const mine = sprite.variable("mine", 0);
       when.keypressed("s", () => {
           saveText = JSON.stringify(player);
           store.set("backup", saveText);
       });
       when.keypressed("l", () => {
           player = JSON.parse(store.get("backup"));
           looks.say(player.name + ": " + player.gold + " gold");
       });
       when.keypressed("c", () => {
           mine = clone(player);
           mine.gold = 0;
           looks.say(player.gold + " / " + mine.gold);
       });
Pitfalls this example already avoids (the full list is in guide data-structures): the condition is size(player.items) > 0 or a comparison, never the object itself (E_SLOT_TYPE); player.gold += 5 and the literal 100 store real numbers in both run modes; a copy is clone(player), not mine = player (same reference); store.* is memory only, so the save keeps the JSON text in the variable saveText (and the project file writes the object as a string); player.hp -= 10 on a missing key would store text, so it is guarded by player.has("hp").
Check it: gandi run --json '{"frames":30,"inputs":[{"frame":3,"key":"e"},{"frame":8,"key":"s"}]}' then gandi assert --json '{"checks":["saveText contains \\"sword\\""]}' --strict-exit. A project without the extension answers gandi check with E_MDT_MISSING: install it (guide extensions), read the page again, then write.
Example 3, a multi-scene game (guide scenes has the concepts and commands). Scenes: 菜单 (entry), 关卡, 结算, and 音乐 (background, no picture). The cross-scene sprite Hud (gandi scenes set-sprite-scenes --sprite Hud --scenes '*') shows the score in every scene and keeps the best score in its own variable. The level number travels as a scene parameter, the score as a global variable; the sprites are 菜单/Director, 关卡/Director, 关卡/Target, 结算/Director, 音乐/Director.
   Levels 菜单/Director/main.js:
       when.flagclicked(() => { gandiScene.runScene("音乐"); });
       when.keypressed("space", () => { gandiScene.switchToWithParams("关卡", {level: 1}); });
   Levels 音乐/Director/main.js:
       gandiScene.whenSceneStarts(() => {
           while (true) { sound.playuntildone("bgm"); }
       });
   Levels 关卡/Director/main.js:
       const score = stage.variable("score", 0);
       gandiScene.whenSceneStartsWithParams((level) => {
           score = 0;
           waitUntil(score >= level * 5);
           gandiScene.switchToWithParams("结算", {points: score, level: level});
       });
   Levels 关卡/Target/main.js:
       const score = stage.variable("score", 0);
       when.thisspriteclicked(() => {
           score += 1;
           motion.gotoxy(random(-200, 200), random(-120, 120));
       });
   Levels 结算/Director/main.js:
       gandiScene.whenSceneStartsWithParams((points, level) => {
           looks.say("level " + level + " done, score " + points);
           wait(2);
           gandiScene.switchToWithParams("关卡", {level: level + 1});
       });
   Levels 全局~shared/Hud/main.js:
       const score = stage.variable("score", 0);
       const best = sprite.variable("best", 0);
       when.flagclicked(() => {
           while (true) {
               if (score > best) { best = score; }
               looks.say("score " + score + "  best " + best);
           }
       });
   Levels /自动化/tests/Levels.json:
       {"version":1,"name":"Levels","cases":[
       {"name":"menu to level","run":{"frames":20,"scenes":true,"inputs":[{"frame":2,"key":"space"}]},"checks":["关卡:score == 0"]},
       {"name":"level cleared","run":{"frames":40,"scenes":true,"inputs":[{"frame":2,"key":"space"}],"setup":[{"frame":10,"scene":"关卡","variables":{"score":5}}]},"checks":["Hud.best >= 5"]}]}
Notes: the hat parameter names (level, points) are the keys of the pairs; the result scene reads points, never the global score, so the two cannot be confused. Starting 关卡 directly with run --scene passes no parameters, so level is empty and the level ends at once: test it from the menu, or stage parameters with gandi scene switch 关卡 --params '{"level":2}'.
Check it: gandi test-check --file Levels.json --strict-exit, save it with write_file at /自动化/tests/Levels.json (baseRev null), then gandi tests and gandi test REF --expected-rev REV --strict-exit. By hand: gandi run --json '{"frames":20,"scenes":true,"inputs":[{"frame":2,"key":"space"}]}' then assert "关卡:score == 0"; background music: gandi run --background 音乐 --scenes.
Example 4, sets and callbacks (marketplace version test.moreDataTypes only; the old moreDataTypes rejects it with E_MDT_MISSING). Data structure sugar, callbacks and the dotted extension id together.
   Market sets-and-callbacks.js:
       const prices = stage.variable("prices", 0);
       const seen = stage.variable("seen", 0);
       const cheap = stage.variable("cheap", 0);
       const total = stage.variable("total", 0);
       const doubled = stage.variable("doubled", 0);
       const sum = stage.variable("sum", 0);
       when.flagclicked(() => {
           prices = { apple: 3, pear: 5, fig: 8 };
           seen = new Set();
           total = 0;
           for (const [name, price] of Object.entries(prices)) {
               seen.add(name);
               total += price;
           }
           cheap = Object.values(prices).filter((item) => item < 6);
           doubled = cheap.map((item, index) => item * 2);
           sum = doubled.reduce((acc, item) => acc + item, 0);
           looks.say(size(seen) + " kinds, " + size(cheap) + " cheap, sum " + sum);
       });
   Market dotted-id.js:
       const bag = stage.variable("bag", 0);
       when.flagclicked(() => {
           bag = test.moreDataTypes.getNewSet();
           test.moreDataTypes.addToSet(bag, "x");
           looks.say(test.moreDataTypes.sizeOfObject(bag));
       });
Notes: break; and continue; inside for...of are ignored when compiled (W_FOREACH_BREAK); an inner callback must not use the outer callback's item or index (E_PARAM_SHADOWED); Set.union and friends return empty sets when compiled, so use merge(a, b). The second page shows the dotted extension id form, test.moreDataTypes.getNewSet(), that a read prints for blocks without sugar.
Check it: gandi blocks moreDataTypes shows which version is installed; gandi check REF --file page.js --strict-exit; gandi run --json '{"frames":5}' then gandi assert --json '{"checks":["total == 16","sum == 16"]}' --strict-exit.
3. After writing, in this order. (1) gandi check REF --file page.js --strict-exit: read warnings and notes, not only valid; valid:false exits 2 with E_CHECK_INVALID on stderr. (2) gandi write REF --file page.js --base-rev REV: normalizedEqualsInput false means the stored page reads differently from what you sent, look at firstDifference. (3) gandi arrange --dry-run, then gandi arrange when pages are messy (scripts without @at are already arranged on write). (4) gandi run --json '{"frames":120}' --strict-exit, then gandi logs and gandi state; a script that never runs usually has no event hat. (5) gandi assert --json '{"checks":[...]}' --strict-exit with real inputs, and save repeatable ones as a suite (guide testing). (6) Data and scenes: gandi export --output NEW.sb3 and reopen, gandi scenes for the scene table.
4. Error codes, one line each (check and write return them in diagnostics with a line, a message and usually a fix):
- E_UNKNOWN_VAR: the name is not declared anywhere visible (typo, other sprite or scene, or a callback parameter used outside its body). Declare it or fix the name.
- E_AMBIGUOUS_VAR: the name exists twice (sprite and global, or variable and list). Declare the one you mean.
- E_SLOT_TYPE: wrong kind of value or callback for a slot, for example an object or list as a condition. Use size(x) > 0 or o.has("k"); lambda blocks take an expression body, C blocks take a { } body.
- E_UNKNOWN_BLOCK: no such block, or its extension is not installed. gandi blocks WORD, then guide extensions.
- E_UNKNOWN_ARG: an object literal as the first argument is read as named arguments. Wrap it in parentheses.
- E_UNKNOWN_SCENE: no scene has that name (the message suggests close ones); E_SCENE_AMBIGUOUS: several do. Check gandi scenes; rename a scene or use its id.
- E_PARAM_SHADOWED: an inner callback uses the outer callback's item or index. Copy it into a variable first.
- E_ASSIGN_PARAM: define and callback parameters cannot be assigned. Copy into a declared variable.
- E_UNSUPPORTED_FOR: only for (let i = 1; i <= n; i++) is supported. Use while or repeat; for...of needs the marketplace extension.
- E_HAT_PARAMS: more callback parameters than the hat has ovals. Remove the extra names.
- E_MDT_MISSING: data-structure sugar without the extension (or a marketplace-only form on the old one). Install it (guide extensions), read the page again, write.
- E_MDT_RECEIVER: sugar like sort or pop on a plain Scratch list. Use an object list or moreDataTypes.getScratchList("L").
- E_MDT_NULL: null cannot be stored. Test o.has("k") or o.k == "".
- E_DEGRADED_WRITE: the page was read as a preview because an extension is missing. Install the extension, read again, then edit.
- E_CONFLICT: the file changed since you read it. Read details.changed and actualRev, merge, write at the new rev.
- E_FOLDED_LIST: a folded big list declaration has no such list. Read with --full or declare the list.
- W_GANDI_ONLY: original Scratch cannot open a project with this block (===, **, ?:, break, continue). Fine for Gandi 3; avoid when sharing.
- W_INDEX_FROM_ONE: a literal index 0 reads nothing. Indexes start at 1.
- W_COMMENT_DROPPED: a plain // or /* */ comment is not stored. Use /** text */ to keep it as a block comment.
- W_MDT_LENGTH: .length on an object or list is wrong at run time. Use size(x).
- W_FOREACH_BREAK: break and continue are ignored in for...of when compiled. Wrap the rest in an if.
Checklist before you stop: index consulted; pages written at the rev you read; check clean or every warning explained; run with real inputs; assertions or a saved suite prove the behavior; layout arranged; no loose sprites (guide organize).`,
    timing: `When script execution yields a frame, and what that means for structure.
Yields one frame per call/iteration: any extension block that returns a Promise (for example text.setText); in a procedure that is NOT @warp, every iteration of repeat, for (for_each), repeatUntil and while (true) (forever) / while loops; wait(...), glide and waitUntil(...) always. @warp runs the whole body inside the current frame with no yielding, so use it for loops that only compute.
Consequences:
1. A non-warp procedure with a loop called every frame from a forever slows the caller by one frame per iteration. Mark it @warp so the loop finishes inside the frame. This is about when the result is ready, not about saving CPU: a loop that only computes costs very little in compiled mode (guide performance).
2. A non-warp @reporter that contains a loop, used as an expression, returns an empty value because the caller does not wait for it. Value-returning procedures with loops must be @warp: 
const sum = sprite.variable("sum", 0);
const i = sprite.variable("i", 0);
@warp @reporter
define("total %n", (n) => { sum = 0; for (let i = 1; i <= n; i++) { sum += i; } return sum; });
(a for loop counts a declared variable from 1 to n; guide syntax.)
3. Many scripts, and many clones, that each run their own forever loop are normal in Gandi 3; do not merge loops into one big forever to save threads. Keep one owner per job so two scripts do not fight over the same variable or sprite.
4. An extension block that returns a Promise costs a frame each time you call it in a loop, so a loop of such calls advances one per frame. Call it when the value changes if the loop must stay fast; ordinary synchronous extension blocks have no such cost.
Costumes: looks.costume("name") is a menu reporter and always equals the string you gave it. For the current costume use looks.costumenumbername("name") or looks.costumenumbername("number").
Observed, cause not confirmed: a clone that switches costume in the same frame it is created and then shows can stay on the source's first costume. Workaround: do the costume switch and looks.show() inside the first iteration of the clone's forever loop instead of right after control.start_as_clone.`,
    performance: `Performance in Gandi 3: build what the game needs, measure, and fix only what the measurement shows.
Bottom line: Gandi 3 compiles scripts to JavaScript by default (project setting compiled, on) and its scheduler, collision and renderer are built for projects with thousands of clones and thousands of live threads. It is roughly an order of magnitude faster than original Scratch on script work. Do not bring original Scratch's habit of rationing clones, loops and broadcasts into a Gandi project, and do not cut features out of worry about frame rate.
Do NOT do this (original Scratch habits):
- Replacing clones with list-simulated entities, or hand-merging clones into one sprite that draws and updates everything. Likewise do not model structured data (inventory, config, entity records) with many variables or parallel lists: an object or list variable from the Advanced Data Structures extension holds it directly (guide data-structures).
- Capping bullets, enemies, particles or tiles at a few dozen. Use clones for them; each clone runs its own script.
- Lowering resolution, shrinking the stage or dropping visual quality up front.
- Merging many loops into one giant forever to reduce thread count, or unrolling loops by hand.
- Treating broadcasts as expensive: one broadcast per event, even every frame, is fine.
- Using @warp "for speed" everywhere. @warp decides whether a loop finishes inside the frame (guide timing), not how fast it runs.
- Dropping a requested feature because it "might lag". Build it, run it, measure it.
Safe to use, with measured numbers (compiled mode; Chrome on integrated Intel graphics with a 720x540 draw buffer unless noted; the clone scripts move, turn, bounce at the edge and do some arithmetic every frame):
- 10,000 clones, each with its own forever script, all drawn: 61 fps with the frame cap at 60, 97.6 fps with the cap at 120; median frame 9.9 ms.
- 3,000 clones: about 0.95 ms of VM time per frame (about 4.14 ms interpreted).
- A game engine driven by 10 broadcasts per frame, 302 units and 1,224 clones, about 2,700 threads started per frame and about 34,000 extension block calls per frame: 60 fps at display refresh (75.7 fps with vsync off) on an i7-11800H.
- Compiled versus interpreted, measured in node: loops of arithmetic, list, string and recursion work in a warp loop ran 60 to 130 times faster; an ordinary per-frame loop about 4 times; a ray-tracing project 17 s per frame interpreted versus 0.25 s compiled. Typical game scripts sit near the lower end of that range, compute-heavy ones near the upper end.
- Extension blocks that return at once: about 0.4 microseconds per call compiled versus 1.9 interpreted (median over 797 blocks of the extension library). Blocks that touch the DOM, IndexedDB or do matrix maths cost microseconds themselves, so extension-heavy scripts gain less.
These numbers are for cheap per-clone scripts; a script that does heavy work per clone costs what that work costs. They show that the number of clones, threads and broadcasts is not the thing to ration.
What really costs something (and the way round it):
- Clone cap: a project starts with maxClones 300 per scene (about three times that across scenes) and start_as_clone silently stops creating beyond it. Raise it: gandi settings --set maxClones=unlimited (or a number; settings changes are not undone by undo_turn, last write wins). The project framerate setting also starts at 30: set framerate=60 (0 follows display refresh) when a game should run at 60.
- Spawning thousands of clones in one frame is a one-off hitch, about 0.11 s for 3,000 and 0.28 s for 10,000 (VM only). Spawn inside a loop that yields, or in batches over a few frames, if a visible hitch matters.
- Frame yields: a Promise-returning extension block advances one iteration per frame; a non-warp loop yields every iteration (guide timing). A warp loop that never finishes uses the whole 500 ms per-frame warp budget and the project drops to a couple of frames per second: never put an endless wait inside @warp.
- Touching: touching-sprite checks across hundreds of overlapping clones are expensive (800 clones each asking once ran at about 15 fps) and touching-colour checks are worse (800 clones each asking runs near 1 fps, because every query reads back from the GPU). For mass collision use distance or coordinate arithmetic, or the physics extension; keep colour checks to a few sprites.
- Drawing: identical clones (same costume, no graphic effects, consecutive in layer order) are drawn in one batch. Many distinct costumes or per-clone graphic effects are drawn one at a time, so with thousands of such clones draw cost grows; measure before adding effects to every clone.
- Large costumes and GPU memory: textures share a budget of roughly ten screens of RGBA (96 to 384 MB). Costumes over about 4 million pixels are tiled, and huge or very many distinct large costumes at fullscreen have frozen the stage (GPU out of memory; scripts keep running). Keep costume pixel size near the size it is shown at, and let clones share costumes. A costume that has not been drawn for a while is released and rasterized again when it returns, with a coarser image shown until it is ready (at most 6 ms of rasterizing per frame), so cycling through many large SVG costumes can flicker; prefer smaller costumes for that.
- Physics and lighting extensions have their own cost: liquid of 3,000 points about 25 ms per step and 6,000 points about 56 ms; 300 settling 16 px boxes 7 to 11 ms per step; 43 shadow-casting lights over 70 occluders about 7 ms per frame. Size particle counts and light counts to the measurement, not to a guess.
- Compiled lists have no 200,000-item cap that the interpreter enforces, so memory is the limit; compiled mode reports errors differently from the interpreter, and turning compiled off is for debugging only.
How to confirm: write the feature first, then measure.
1. gandi run --json '{"frames":300}' and read result.ms (real milliseconds for all frames), worstFrameMs and slowFrames (frames over 50 ms). ms divided by frames is the average cost per frame; 60 fps needs about 16.7 ms or less. result.time.fps is the nominal simulated rate, not a measurement. The runner shares the editor's machine, so leave headroom.
2. Check counts and state with gandi state and gandi assert --json '{"checks":["Bullet.clones >= 1000"]}'; a count stuck at 300 means the clone cap above.
3. The bar is 60 fps. Under 60 is a failure; to see real headroom set framerate=120 during the measurement (and put it back afterwards), and report the actual number and at how many entities it falls below 60, not just that it reached the cap.
4. Only if the number is below the bar, find the cause with the list above (halve the clone count or switch an effect off and run again), change one thing, and measure again.`,
    score: `Sound scores (sound2). Create /声音/<name>.score.json (under the sprite's sound directory) with baseRev null; existing score files hold {assetId, score}: keep assetId, write at the rev you read. New files take a raw Score, or {"score":{...},"normalize":true} to set master.volume so the peak is near 0.8. Optional sampleRate (integer 8000..48000, default 44100) and channels (1 or 2, default 2) go on the same envelope: {"score":{...},"sampleRate":22050,"channels":1}; anything else is rejected with E_MEDIA. Maximum 1 MiB and 5 minutes of rendered length. GM instruments render quietly; check the returned levels (peak, rms, quiet).
Score: {bpm 20..400, tempoMap:[{bar,bpm}], meter:[{bar:0,num:4,den:4}] (at least one), key:[{bar:0,tonic:0,mode}] (at least one; mode major|minor|pentatonic|blues|dorian|chromatic; tonic 0 = C), swing 0..1, loop:{from,to} in beats or null, tracks:[...], markers?:[{id,at,name}], buses?:[...], master?}.
Track: {id,name,instrument,regions,volume 0..1,pan -1..1,mute,solo,effects:[],colour,sends?:{<busId>:0..1},output?:<busId>}. sends copies the signal after the fader to a bus (shared reverb); output moves the whole track into a bus (a group). Unknown bus ids fall back to the main output.
Region: {id,at,length,notes,repeat?}. at and length are beats from the track start; repeat is a number >= 1; notes past length are cut. Note: {id,start,length,pitch,velocity,tie?}; start is RELATIVE to the region (beats); velocity 0..127; pitch is MIDI 0..127.
Instrument type values: gm {program 0..127, drums?:true for the GM percussion channel, bank?, variant?}; builtin {index 0..20} (the Scratch music extension instruments); drums {} (the extension's 18 percussion sounds: Note.pitch is the drum number 1..18); synth {patch}; sampler {patch}. Any other type is rejected with E_MEDIA naming the track (tracks[i].instrument). Prefer gm: {"type":"gm","program":0} is a piano; a Region may also carry its own instrument.
Effects (track.effects, bus.effects, master.effects): {kind,bypass:false,mix 0..1,params:{...}}; mix is ignored by filter, compressor and eq. Param keys and ranges:
- reverb: size 0.1..8 (s), damp 0..1, predelay 0..150 (ms)
- delay: sync 0..8 (0 uses time; 1..8 = 1/16, 1/8 triplet, 1/8, dotted 1/8, 1/4, dotted 1/4, 1/2, whole), time 1..2000 (ms), feedback 0..0.95, tone 200..16000 (Hz)
- filter: type 0..3 (low-pass, high-pass, band-pass, notch), cutoff 20..20000 (Hz), resonance 0.1..20
- distortion: drive 0..1, tone 500..16000 (Hz), level 0..1
- chorus: rate 0.05..8, depth 0..1, delay 1..30 (ms), feedback 0..0.7
- compressor: amount 0..1
- eq: lowFreq 40..600, lowGain -18..18 (dB), midFreq 200..6000, midGain -18..18, midQ 0.3..8, highFreq 1500..16000, highGain -18..18
Buses: [{id,name,effects,volume 0..1}], each is a track without an instrument. Master: {volume,limiter:true,effects?:[]}; volume may exceed 1 (it is squared like the mixer fader), limiter is a soft clip that defaults on, master effects run before the master fader.
Minimal: {"bpm":120,"tempoMap":[],"meter":[{"bar":0,"num":4,"den":4}],"key":[{"bar":0,"tonic":0,"mode":"major"}],"swing":0,"loop":null,"tracks":[{"id":"piano","name":"Piano","instrument":{"type":"gm","program":0},"volume":0.8,"pan":0,"mute":false,"solo":false,"effects":[],"colour":0,"regions":[{"id":"phrase","at":0,"length":4,"notes":[{"id":"c4","start":0,"length":1,"pitch":60,"velocity":100},{"id":"g4","start":2,"length":2,"pitch":67,"velocity":100}]}]}]}`,
    variables: `Two supported routes; variables.json is NOT required before a DSL declaration.
Recommended DSL: const score = stage.variable("score", 0); const items = sprite.list("items", []); const message = broadcast("message");
Use the declared name directly, as in JavaScript: score = 0; score += 1; score++; items.push(v); items.length; items[i] (indexes start at 1); event.broadcast(message). The older data.setvariableto(score, 0) spelling still compiles but is not the recommended one. Query blocks for exact list/variable operations. Variables, lists and broadcasts that already exist need no declaration: they resolve by name (a sprite variable and a global with the same name, or a variable and a list with the same name, is E_AMBIGUOUS_VAR: declare the one you mean). Reading a page only declares what that page uses, so a large project does not drag every list into each page; writing never deletes the ones left out. A for loop counter must exist or be declared first (const i = sprite.variable("i", 0);). Big list declarations (more than 20 items or 2 KB) are folded when you read: sprite.list("items", [/* 300 items */]) writes back as "keep the list as it is" (no such list: E_FOLDED_LIST), read --full returns every item. Scene-scoped variables and scope changes: guide scenes. References without declarations never create variables. check is readonly; successful write creates missing declarations. Declaring an existing name/type does NOT reset its current value: initialize inside when.flagclicked. Structured values (objects, nested lists, sets) in a variable: guide data-structures.
JSON route: read the existing variables.json, preserve all existing entries, merge additions, and write with that file's rev (NOT baseRev:null).
Minimal entries: {"score-id":{"id":"score-id","name":"score","type":"","value":0,"isCloud":false},"items-id":{"id":"items-id","name":"items","type":"list","value":[],"isCloud":false},"done-id":{"id":"done-id","name":"done","type":"broadcast_msg","value":"done","isCloud":false}}.
Top level is an object keyed by stable variable ID, NOT {score:0} or an array. type is exactly "", "list", or "broadcast_msg"; list value must be an array of scalars, scalar value number/text/boolean. Broadcasts belong to stage. Rename: change an entry's name (every block that uses it follows; a duplicate name of the same type is refused). Delete: leave the entry out of the file you write back; a variable that blocks still use is refused with E_VARIABLES and details.usedBy (the sprites using it), so delete or edit those blocks first. Type and cloud flag never change (remove it and declare a new variable); cloud variables and broadcasts can be neither renamed nor removed here. Omitting an entry you did not mean to delete deletes it: always start from the file you just read. E_VARIABLES includes an example and field.
Shared data and shadowing: declare data that several sprites use on the stage (stage.variable / stage.list), then every sprite reads and writes it by name with no extra block. Declaring the same name with sprite.variable / sprite.list creates a NEW variable owned by that sprite which hides the stage one for that sprite only (the empty local list is what the sprite then reads, so lookups come back empty or 0 and nothing errors). Never declare a name with sprite.* when the stage already has it unless you want a separate copy. To undo it: first rewrite the sprite's pages so they declare the stage one (const x = stage.list("x", [])), which re-points every block at it; then remove the sprite's entry from its variables.json (it is refused while any block still points at it). Before declaring, read the stage's variables.json and the sprite's.
Reading another sprite's own data: sensing.of("variable name", "Sprite") reads that sprite's (or "_stage_"'s) plain variables and properties such as "x position"; it does NOT read lists (a list comes back as 0). For a list another sprite needs, keep it on the stage, or copy the values you need into a variable.`,
    testing: `Run is frame-limited with simulated project time: nominal project frame duration (30/60/etc fps) advances timer, wait, glide, deltaTime, physics and particles per frame. Wall execution time is separately ms. Network/audio/third-party wall clocks are NOT deterministic. Read result.time and load/stopReason/state.
Default greenFlag:true starts/reset scripts. Default stopAfter:false pauses at the last frame preserving threads. Continue with greenFlag:false; stopAfter:true terminates threads, so it is NOT a resumable pause. Background is default and leaves the editor project state untouched; host-stage takes over the editor stage and can change file revisions. runner_reload reloads source and resets background state.
Example: run({frames:60,sampleEvery:10}); then run({frames:30,greenFlag:false,inputs:[{frame:2,key:"space",down:true},{frame:12,key:"space",down:false}]}).
Input frame starts at 0 relative to EACH call, sent before that frame. Key without down taps for one frame; mouse without down only moves. Mouse coordinates are stage-centered, x right/y up. Click example: inputs:[{frame:2,mouse:{x:0,y:0,down:true}},{frame:12,mouse:{x:0,y:0,down:false}}]. Hold across enough frames for polling loops; inspect samples/feedback, not just exit status. Inputs outside frames are rejected. End/cancel releases injected keys and mouse.
setup without frame applies after the first greenflag initialization frame; explicit frame applies BEFORE that frame. setup is controlled state, not normal player input. Report any setup use honestly.
assert --strict-exit and check --strict-exit return exit2 on semantic failure (assert default exit0; check, test-check, patch --dry-run and call check exit2 on valid:false by default, GANDI_CHECK_EXIT=0 restores exit0 for old scripts). run --strict-exit rejects unmet until or reported execution errors. Transport/argument errors exit1. See guide assertions.
Saved regression suites: JSON {"version":1,"name":"Smoke","cases":[{"name":"initial-score","run":{"frames":1,"read":{"variables":["score"]}},"checks":["score == 0"]}]}. Optional root evidence:{logs:boolean,state:boolean}. Assertion grammar is the same as assert; query guide assertions, do not invent JavaScript or variable.score syntax. run fields inherit supported frames/inputs/setup/read parameters; setup remains controlled state, not player input. Each case gets a fresh background realm using the same captured project snapshot, never a prior case's state. Host project is untouched; project third-party code still executes under normal runner consent. Tests never auto-install extensions.
Validate locally authored content using test-check --file suite.json --strict-exit (or --stdin); this is readonly validation without test execution. Save via ordinary write_file at /自动化/tests/<safe-name>.json with baseRev:null for creation; safe-name must match ASCII ^[A-Za-z][A-Za-z0-9_-]{0,63}$. Later writes use the saved suite's original revision. tests lists kind:test, then read its canonical ref/rev. Run test REF --expected-rev REV [--case NAME] --strict-exit: requires binding and read/run authorization; it executes code but does not require host edit permission. A saved suite revision is mandatory. One --case is supported; multiple filters use call run_test_suite with caseNames. Results include explicit passed:boolean, summary and case diagnostics; failed/error cases or incomplete budget/snapshot diagnostics must not be claimed as passing. Explicit filters report scope.fullSuite:false and excludedCases; passing selected cases can strict-exit0, never claim a full-suite pass. Unexpected skipped cases still strict-exit2. Default exit0 preserves the result; strict suite failures exit2. A readonly snapshot query never loads a runner; run/test initializes it explicitly.
view --output stage.png requests real PNG; .jpg requests JPEG. Other file previews may only support PNG and mismatched extensions are rejected before writing. Returned mime/encoding/describes/complete explain capture: renderer-only, not variable/list monitors or editor chrome; renderer text-drawable bubbles are included; DOM monitors/question UI/HTML and separate-canvas overlays are excluded.
Verifying what is SEEN, not only numbers. The background runner has a real renderer: after any run (leave stopAfter off so the state stays), gandi view --output shot.png saves the stage as an image you can open and look at. Numbers alone do not prove screen behaviour (a sprite at the right x/y can still be off screen, hidden behind another, unlit, or not following the camera). Use pictures for: camera and HUD (take one picture, move, take another: the world must shift and the HUD must not), layering and occlusion, costumes and effects, lighting and particles, text on screen. Take two pictures in the SAME runner and compare them; a single picture rarely proves anything. If you cannot open an image, gandi view --text prints the same capture as a character grid plus a legend with the position of every colour: compare two legends the same way.
Verifying motion and controls. Feed real input and sample every few frames: run({frames:60,sampleEvery:2,read:{sprites:["Hero"]},inputs:[{frame:2,key:"space",down:true},{frame:8,key:"space",down:false}]}) returns samples with the sprite position per sampled frame, so jump height, air time, speed and landing are measured, not guessed: read the peak y, the frame it happens at, and the frame the sprite is back on the ground. Change one constant, run the same inputs again, compare the samples.
What still needs the human: whether it FEELS right (responsiveness, weight, fun), sound, and anything on the layers the capture excludes. Say exactly which of these you verified with pictures or samples and which you did not, instead of "cannot verify".`,
    assertions: `Assertions are NOT JavaScript or JSONPath. Syntax: <variable or sprite.property> <operator> <value>.
Operators: == != > < >= <= contains. Examples: score >= 3; Hero.x > 0; Hero.visible == true; Hero.clones == 4; Hero.saying contains "done"; items contains "key"; phase == "finished".
Properties: x y direction size visible costume costumeNumber clones saying layer. Sprite-private variable: Hero.score.
Numeric expected values allow Scratch numeric coercion. Equality for text is case-insensitive; contains for text is substring (case-sensitive), for lists is membership. Quote text containing spaces. No ===, &&, functions or lists.items.length. Multi-scene projects: prefix a scene as Scene:name (guide scenes); a scene id prefix must be quoted because ids can contain colons, so use the ref field of gandi scenes.
assert returns {passed,failed,results}; invalid syntax is a failed result with error. Default exit0 is compatible, so use --strict-exit for automation (failed>0 => exit2). run.until uses the same expressions, checks after every frame and still obeys frames cap. An unmet until yields conditionMet:false/stopReason:frame_limit; --strict-exit turns it into exit2.`
};
export const commandHelp = {
    up: 'gandi up [--open] [--url URL] [--origin URL] [--wait SECONDS]\nOne command from nothing to "bound to the open project", safe to repeat: starts the CLI hub (restarts it when it runs an older CLI), waits up to --wait seconds (default 180, 0 = do not wait) for an editor tab to connect, selects it (follows a reloaded tab; with several open, the most recently connected, or the one with --origin) and binds it. The one step only a human can do: open the editor (https://gandi.kuke.ink/editor/, another trusted site or a local one), click "连接 CLI / Connect CLI" in Settings (gear, top right) > CLI and approve once; up prints that and waits. --open opens --url (default the online editor) in the default browser. Prints the project summary and the next commands.',
    restart: 'gandi restart\nStop and start the CLI hub (e.g. after updating the CLI: E_HUB_OUTDATED). Grants are kept; editor tabs reconnect by themselves within seconds, then gandi up.',
    pull: 'gandi pull DIR [--force]\nWrite the whole project to the local folder DIR, one file per virtual file, with short paths (主场景/Hero/main.js; a ~id only where two siblings share a name). Costumes come as .pixels.txt (pixel art), .svg or .png; sounds as .score.json (made from a score) or .wav/.mp3. DIR/.gandi/sync.json records each file\'s id, revision and content hash for push. Pulling again updates files you did not change and keeps the ones you did (listed in keptLocalChanges); --force overwrites them, and allows a non-empty folder that pull did not create.',
    push: 'gandi push DIR [--dry-run] [--force] [--delete]\nSend what changed in DIR back to the project in a few checked batches (new sprites first, then variables, costumes and sounds, settings, pages; block pages are compiled first and errors name the local file and line). A failing batch writes nothing of itself; batches before it stay written and are recorded, so fix the file and push again. Files whose meaning equals the version in the editor (rig sections written without their $fields wrapper, a sprite.json differing only in derived fields) are left alone. New files are created: a new <scene>/<sprite>/ directory with sprite.json (and its 造型/ costumes, created together with it), new pages *.js, costumes *.svg/*.png/*.pixels.txt, sounds *.wav/*.mp3/*.score.json, code files under 代码/. A file changed in the editor since the last pull/push is a conflict (nothing is pushed); --force overwrites it. Only a moved revision with unchanged content (block pages also depend on shared variables) is not a conflict. --delete also deletes project files whose local copy was removed. --dry-run checks everything without writing.',
    start: 'gandi start\nStart the background CLI hub, or reuse an authenticated running instance. No install scripts, OS service, automatic consent or browser manipulation. Online editor (https://gandi.kuke.ink/editor/ or another trusted site): Settings (gear, top right) > CLI > Connect CLI, then approve the exact website once locally. Browser local-network permission may be needed. Credentials never printed; wrong service/auth fails closed. Requires default hub endpoint; custom legacy endpoints are not managed.',
    stop: 'gandi stop\nAuthenticated shutdown of the CLI hub and all child connections, without revoking persistent website/device grants. Already stopped is safe. Never kills an arbitrary PID or foreign listener. In-flight effects may already be committed; inspect before retrying.',
    connect: 'gandi connect [--new-code] [--legacy]\nForeground CLI hub; keep this process running (use gandi start for background mode). Online editor: click Connect CLI and approve the exact website once on the local authorization page; subsequent reloads/restarts use website credentials without cross-site cookies. Browser local-network permission may be needed. Local HTTP 127.0.0.1 editors retain authorization at http://127.0.0.1:17396/authorize. --new-code invalidates old grants; --legacy/custom port env retains single-editor pairing.',
    editors: 'gandi editors [--all]\nAuthenticated list of independently connected local editors. Closed or unpaired entries are hidden; --all lists them too. No credentials in output. Choose using gandi use EDITOR_ID. One available editor can be selected automatically; multiple require explicit selection.',
    use: 'gandi use EDITOR_ID | --origin URL\n--origin URL (e.g. http://127.0.0.1:5173) selects the most recently active paired editor with that origin, so a refreshed tab (which gets a new editor ID) is followed without copying the ID. Pass exactly one of EDITOR_ID or --origin. Select a connected editor explicitly; then inspect and gandi bind before nonreadonly operations. Selection never changes the original bound session automatically. Duplicate IDs fail closed. For concurrent agents share GANDI_CLI_HOME and use distinct GANDI_CLI_PROFILE names; a profile isolates only the binding and selected editor, not the pairing credentials.',
    revoke: 'gandi revoke\nRevoke all persistent browser-device grants and close/cancel all active editor connections. Already committed effects are not undone. The next connection requires one new explicit device authorization.',
    export: 'gandi export --output LOCAL.sb3 [--force] [--max-bytes 1..8388608]\nBound native whole-project SB3 archive. Explicit local destination never sent to editor; an existing file is replaced only with --force (written next to it first, then renamed over it). Validates MIME/ZIP/base64/length/SHA256 before opening output. Private base64 omitted from stdout; inspect manifest/warnings and reopen. If the project changes while it is packed (E_STALE_EXPORT) it is packed once more.',
    operations: 'gandi operations [OPERATION_ID]\nSession-scoped bridge receipts retained up to 10 minutes/128 operations. List waiting-approval/running/cancel/result; exact ID returns retained outcome/result/error. Original bound session can inspect receipts after reset/disconnect, no automatic rebind. Unknown outcome is NOT safe to rerun.',
    cancel: 'gandi cancel OPERATION_ID\nRequest cancellation only for current session operation. Previously committed effects are not undone. Query operations afterwards; do not blindly reinstall/rewrite on timeout.',
    grep: 'gandi grep QUERY [--glob GLOB] [--prefix PATH] [--kind blocks] [--context 0..5] [--limit 1..500] [--cursor TOKEN] [--regex | --opcode] [--case-sensitive] [--files | --count] [--json JSON | --args-file FILE]\nThe one command that searches file contents: text, a variable name, a block opcode. Default literal, case-insensitive, per-line UTF-8 text. 1-based UTF-16 locations, exclusive end. --opcode takes a block opcode (motion_movesteps, or an extension opcode) and finds it as written on a page (motion.movesteps). --regex is a bounded fixed-width subset: literals, dot, anchors, character classes, d/w/s escapes; NO quantifiers, groups or alternation. --files lists only the matching files, --count only counts. Skipped binary/oversize/budget scans and inexact counts are explicit. No host filesystem.',
    logs: 'gandi logs [--runner background|host-stage] [--json JSON]\nPure diagnostic snapshot from selected runner; default background. Missing/stale status is explicit. Static host-project lint and page errors are separately labeled, not evidence of background runtime failures.',
    read: 'gandi read REF [--offset LINE --limit 1..2000] [--full]\nBlock pages fold big list declarations to [/* N items */] (writing it back keeps the list as is); --full returns every item. Missing extensions are installed first (installedExtensions in the result); if that fails the page is a read-only preview (degraded, missingExtensions) and writing it is rejected with E_DEGRADED_WRITE until the extensions are installed. Installing runs third-party code; an authorized device skips the prompt.\nReturns content, authoritative full rev and revisionDependencies. Line ranges include partial/range metadata. Never overwrite a file with only a partial read; merge into full content or a revision-protected patch.',
    edit: 'gandi edit REF --edits-file edits.json --base-rev REV [--dry-run]\nJSON file must be an object {"edits":[{"oldText":"exact text","newText":"replacement","replaceAll":false}]}, not an array. 1..50 edits; oldText nonempty; each text at most 512 KiB. --json/--args-file accepts {edits,baseRev}; REF is positional only. Input sources conflict and flag+JSON baseRev duplicates are rejected. --dry-run forwards preview_edit, readonly/no binding/no approval; otherwise edit_file requires binding. Both use the same CAS/checks and never install extensions.',
    tests: 'gandi tests\nReadonly list_files({kind:"test"}) for saved /自动化/tests/<safe-name>.json suites. Read returned canonical ref/rev before running or updating. guide testing.',
    test: 'gandi test REF --expected-rev REV [--case NAME] [--strict-exit]\nForwards run_test_suite({ref,expectedRev,caseNames:[NAME]?}); requires binding and executable project. Fresh background realm per case from one captured snapshot; no host mutation/automatic install. --case may appear once; generic call supports caseNames arrays. Explicit passed:boolean and failed/errors/skipped summary determine strict exit2; argument/transport failure exit1. guide testing/assertions.',
    'test-check': 'gandi test-check --file suite.json|--stdin [--strict-exit]\nReadonly validate_test_suite({content}) without test execution/runner startup/installation. Content 1..256 KiB. valid:false exits 2 (stderr E_CHECK_INVALID, stdout JSON unchanged); GANDI_CHECK_EXIT=0 restores exit 0 for old scripts. Save valid JSON with ordinary write_file to canonical /自动化/tests/<safe-name>.json; ASCII name ^[A-Za-z][A-Za-z0-9_-]{0,63}$. guide testing.',
    write: 'gandi write REF --file draft.js --base-rev REV|null\n--stdin may replace --file. Original rev updates; null only creates a NEW page/folder/sprite or /自动化/tests/<safe-name>.json suite. The result carries the compiler warnings, notes and normalizedEqualsInput (false means the stored page reads differently from what was sent; firstDifference shows where); a one-line summary also goes to stderr, stdout JSON stays complete. Top-level scripts without @at are arranged on write. guide project/variables/testing.',
    check: 'gandi check REF [--file draft.js|--stdin] [--strict-exit]\nReadonly validation. A draft with problems (valid:false) exits 2 and prints E_CHECK_INVALID on stderr, stdout JSON unchanged (same for test-check, patch --dry-run and call check; GANDI_CHECK_EXIT=0 restores exit 0 for old scripts and prints one migration line); --strict-exit keeps exit 2 for any semantic failure (E_VERIFICATION_FAILED); protocol errors exit 1. warnings and notes are in the result.',
    files: 'gandi files [GLOB] [--prefix PATH] [--kind KIND] [--exclude KIND] [--include-rig] [--compact] [--limit N] [--offset N | --cursor TOKEN] [--sort path|id] [--json JSON | --args-file FILE]\nThe one command that lists files. Without GLOB: every file under --prefix (id, path, kind, rev) as an array; sprite entries carry folder (the group part of "group//name"). Rig files (collision, emitter, light sections) are left out because a big project has hundreds; a stderr line says how many were hidden, and --include-rig, --kind rig or your own --exclude show them. --compact keeps only path, kind and rev; --limit / --offset page the array (stderr says where the next page starts).\nWith GLOB (gandi files \'**/*.js\' --kind blocks): paths matched by the glob, where * and ? stay in one segment and a whole-segment ** crosses folders; the leading slash is optional. The result is {files, total, hasMore, nextCursor}, sorted (--sort), paged with --cursor; a project change rejects continuation. --json adds include / exclude glob arrays. --exclude, --include-rig and --offset do not combine with a glob.\nTo search what is INSIDE files use gandi grep.',
    arrange: 'gandi arrange [PAGE|SPRITE] [--dry-run] [--lost-only] [--undo]\nRe-lays out block scripts only (x/y of blocks, comments and frames; code, ids and variables are untouched): related scripts grouped, entry hats on the left, packed to roughly 16:9. No argument means the whole project; locked frames stay. --lost-only moves just scripts piled on the same coordinates. --dry-run reports the plan and needs no binding; --undo restores the last arrangement. In the editor the whole arrangement is one undo step. Writes already arrange scripts that have no @at.',
    settings: 'gandi settings [--set key=value ...]\nWithout --set: print the project settings. With --set: change them, e.g. gandi settings --set framerate=60 maxClones=unlimited turbo=false (numbers, true/false, unlimited; needs gandi bind). Keys: framerate (0 = display refresh), maxClones ("unlimited" = no cap), turbo, compiled, hq, fencing, interpolation, enhancedBlocks. Unknown keys and values outside the range fail with E_ARGS; nothing is clamped. The result shows before/after and which keys changed. Settings changes are not part of undo_turn (no rollback): they are saved with the project and the last write wins.',
    doctor: 'gandi doctor\nNever throws: prints a JSON report to explain connection problems. version, configDir, home, profile; files (credential/binding/selection paths and whether they exist); selection; hub {endpoint, reachable, version, stateDir, sameHome}; warning when the hub was started from another HOME; bridge, paired, bound, loading; editorUnresponsive and lastTimeout when the last request timed out; on failure error {code, message, details} with a hint; next is the one command or action to do now.',
    state: 'gandi state [--sprite A[,B]] [--locals] [--engine] [--json JSON]\nReads variables and sprite state. --sprite NAME[,NAME] and --locals include the sprites\' local variables and lists (--locals alone does it for every sprite). --engine adds what the physics and lighting extensions know about each sprite (body type, mass, velocity, awake, soft body, lights) and their warnings (blocks that failed, hidden sprites that still collide). Reads the background runner unless json says runner:"host-stage".',
    patch: 'gandi patch --file changes.patch|--stdin [--revs revs.json] [--dry-run]\nSeveral files in one validated batch; the per-file results carry rev and warnings/notes (also summarised on stderr). --dry-run validates only; valid:false exits 2 (E_CHECK_INVALID).',
    assert: 'gandi assert --json \'{"checks":["score >= 3","Hero.visible == true"]}\' [--strict-exit]\n--args-file file.json is equivalent. Default background; json runner:"host-stage" reads editor state. guide assertions. Failed checks exit2 only with --strict-exit.',
    run: 'gandi run [--json JSON|--args-file FILE] [--strict-exit]\nDefault {frames:60,greenFlag:true,stopAfter:false,runner:"background"}. Simulated time per nominal frame, real ms separately. Continue greenFlag:false; stopAfter:true deletes threads. guide testing for clicks/setup/until. In the background runner Date.now() and performance.now() read the simulated time during each step (monotonic; so third-party extensions that read the wall clock reproduce): "realClock":true switches that off. Timestamps stored during a step run ahead of the real clock (time.wallClockShiftMaxMs says by how much). The host-stage runner keeps the real clock unless "realClock":false. Long runs: every command takes --timeout MS|Ns (1 s to 600 s; env GANDI_CLI_TIMEOUT_MS), e.g. gandi run --timeout 120s; after a timeout the outcome is unknown, query gandi operations before retrying.',
    view: 'gandi view [REF] [--json JSON|--args-file FILE] [--output stage.png]\n.png requests PNG, .jpg/.jpeg JPEG. Explicit json format must agree. Output mime/signature is validated before writing. Renderer capture excludes monitors/editor chrome; inspect describes. REF draws a file instead of the stage: a costume, a block page, or a sound as its waveform with duration and peak level (gandi view /主场景/Hero/声音/jump.wav --output jump.png).',
    blocks: 'gandi blocks QUERY [WORDS...] [--dsl] [--limit 1..100] [--offset N] [--paged]\nExact loaded-runtime opcode, phrase or multi-token query across category/DSL/opcode/zh/en. --paged/--offset returns items,total,hasMore,nextOffset; otherwise legacy array. Unloaded extension previews use extension-blocks, not this authoritative installed schema. --dsl prints one line per block as written on a page (e.g. gandiPhysics.platformer(0, false);) with its text as a comment, instead of the full JSON.',
    extensions: 'gandi extensions [QUERY words...] [--limit 1..200] [--offset 0..10000] [--paged] [--source bundled|extension-service|loaded-from-url|all] [--tag TAG] [--loaded|--unloaded] [--search-in introduction|blocks|all] [--include-hidden]\nNo query lists configured entries, default limit 50. The count/extensions/catalogue object remains; count is returned entries, total is matching entries. Inspect pagination and scan/source status before concluding absence. Introductions are searchable multilingual literal task descriptions, not semantic inference. All means configured sources, not all Internet extensions; a configured community marketplace is unenumerable. Catalogue/source fetches read inert text and may use network, never execute/install code or write project CAS state.',
    extension: 'gandi extension EXACT_ID\nRead-only enhanced introduction/source detail or exact community marketplace lookup (when the deployment configures one). Network failure is unknown, not absent. No installation or code execution.',
    'extension-blocks': 'gandi extension-blocks ID [QUERY words...] [--limit 1..200] [--offset 0..10000] [--source auto|runtime|static]\nRead-only block preview, default limit 50. auto prefers loaded runtime metadata; runtime never installs; static parses unused extension source AST as inert text without executing/installing it. Static results are partial, nonauthoritative and runnable:false; dynamic menus remain unknown. Inspect incomplete/source-failure metadata, then query blocks again after an explicitly approved install for authoritative runnable DSL.',
    'extension-sources': 'gandi extension-sources\nRead-only configuration/status of all configured sources, including unavailable/incomplete sources and a configured (unenumerable) community marketplace. Not an all-Internet catalogue. No arguments, installation, code execution or project CAS writes.',
    tools: 'gandi tools [QUERY]\nList local shared schemas without editor. QUERY filters tool name/description; use gandi call TOOL --json JSON.',
    guide: 'gandi guide [start|development|recommended-extensions|organization|layout|project-settings|project|organize|scenes|data-structures|examples|timing|performance|variables|testing|assertions|syntax|procedures|comments|extensions|scripts|frames|score|diagnostics|physics|particles|lighting|camera-hud]\nBefore substantial project work read development (native extension selection, focused folders/pages, code frames, meaningful comments, readable two-dimensional layout); recommended-extensions, organization, layout and project-settings accompany it. Startup/project/organize (sprite and page structure)/scenes (several scenes: paths, management, running, DSL blocks, design patterns)/data-structures (objects, lists and sets in variables: sugar, the two extension versions, traps, skeletons)/examples (a task index and four complete example projects: what to write, which guide to read, how to check it)/timing (frame yields, @warp)/performance (what is cheap in Gandi 3, what is not, how to measure)/variables/testing/assertions/score and static syntax (JavaScript-style, lossless)/procedures/frames/comments work offline. Exact installed opcodes, fields, variables and extension capability still require paired runtime discovery.'
};

// Commands added after the table above (kept next to it so every command in the schema table has targeted --help).
commandHelp.rm = `gandi rm PATH_OR_ID... [--confirm] [--no-restore-point]
Delete things from the project. Without --confirm nothing is deleted: the result lists what would go and what goes with it (wouldDelete, alsoDeletes), with the same checks as a real delete; a refused delete exits 2.
What you can delete: a whole sprite (its directory path ending in /, or its sprite.json: costumes, sounds, pages and rig go with it; the stage cannot be deleted), a costume or a sound (its file under 造型/ or 声音/; a sprite's last costume cannot go; blocks that still name it are reported as warnings), a block page (a sprite's root page cannot), a page folder (path ending in /, everything inside goes), an asset or script file. Costume and sound directories are not deletable as a whole. Variables are not files: remove their entry from variables.json (guide variables). Scenes: gandi scenes delete.
Getting it back: a delete is NOT undone by gandi turn undo (a deleted sprite, costume or page cannot be recreated from a file). With --confirm a restore point is saved first and its id is returned as restorePoint; gandi history restore ID --confirm brings the whole project back to that moment, losing everything done after it. --no-restore-point skips the save.
Several paths are validated together before anything is deleted; if one still fails midway, rollback is best-effort and cannot recreate what was already deleted. It is the same operation as apply_patch's "*** Delete File: PATH".`;
commandHelp.history = `gandi history list [--limit N] | show ID | save [NAME] | restore ID --confirm | delete ID... --confirm
The editor's version history (版本历史), the browser-local part: whole-project versions of THIS project, newest first. The editor saves one by itself 30 s after edits stop, on every successful save, before each CLI turn and before scene operations; identical content is never stored twice. Versions live in the browser, not in the project file (clearing site data loses them), so they do not replace gandi export.
list shows id, time, kind (auto | manual | saved | ai | risky | before-restore), name and an automatic summary ("改了 主角 的积木"); show ID adds per-sprite changes against the previous version (blocks added/removed/changed, costumes, sounds, variables). save stores one now (a manual version, never cleaned up automatically). restore replaces the WHOLE project with that version; the current state is saved as a "before-restore" version first, so a restore can itself be undone; refused in a collaboration room (in the editor, someone with the import permission can restore the whole room). delete removes versions for good and frees assets nothing else uses. Without --confirm, restore and delete only explain what would happen. Cloud and released versions are only in the editor's panel. gandi restore list | save | apply is the old spelling of the same thing.`;
commandHelp.restore = `gandi restore list | save [LABEL] | apply ID --confirm
Whole-project restore points kept in the browser (not in the project file: clearing site data loses them, so they do not replace gandi export). list shows them; save makes one now; apply replaces the WHOLE project with that point (the current state is saved as a "before restore" point first; refused in a collaboration room). Without --confirm apply only explains what would happen. gandi turn begin and gandi rm --confirm save one automatically.`;
commandHelp.turn = `gandi turn begin [TITLE] | undo [TURN_ID] | list
begin saves a restore point and starts an undoable AI turn; list shows turns and the files each changed; undo (only the latest turn can be undone, so the id is optional) reverts the file edits of the latest turn, skipping files edited after it (reported). It does not bring back deleted sprites, costumes or pages, and it does not undo scene operations: use gandi history restore for those.`;
commandHelp.patch += `
--from-dir DIR replaces or adds whole files: every file under DIR is written to the virtual file at the same relative path (an existing file is replaced, a missing one is added), so no hunks are needed. A hunk that does not match reports the closest place, the first differing line, and whether it is out of order. Delete files with gandi rm (or *** Delete File:).`;
commandHelp.check += `
--baseline (needs --file/--stdin) also checks the page as stored and reports only the diagnostics the new content adds, so problems that were already there do not hide your own. Checking the stored page installs the extensions it misses, exactly like gandi check REF without a file.`;
commandHelp.settings += `
--dry-run (with --set) only prints what would change and writes nothing.`;
commandHelp.files += `
--compact lists only path, kind and rev; --limit N --offset N page through the result (stderr says where the next page starts).`;
commandHelp.tools += `
--compact prints name, first sentence and required arguments only (about a sixth of the full size).`;

// Targeted --help for the commands that had none. The behaviour text comes from the tool contract, so it cannot drift.
import {toolContract as contractForHelp} from './tool-contract.mjs';
const toolText = name => contractForHelp[name]?.description ?? '';
commandHelp.bind = `gandi bind
Pin the project that is open in the selected editor. Required once before anything that writes or runs; reading works without it. Without it a write fails with E_NOT_BOUND (gandi up binds too). A reloaded tab or a reconnect that still holds the same project is rebound automatically; a different project invalidates the binding (E_PROJECT_CHANGED): look at it with gandi overview, then bind again. Prints the project overview.`;
commandHelp.overview = `gandi overview
${toolText('get_overview')} Start here, then gandi files --kind blocks and gandi outline.`;
commandHelp.outline = `gandi outline [--json '{...}']
${toolText('project_outline')}`;
commandHelp.mkdir = `gandi mkdir 'SPRITE_DIR/FOLDER/'
Create an empty page folder inside a sprite (the path must end in /). Writing a page into a folder that does not exist creates the folder too, so this is only needed for an empty one. Delete it with gandi rm.`;
commandHelp.scenes = `gandi scenes                                   list every scene with its state and sprites
gandi scenes ACTION [--scene S] [--name N] [--copy-from S] [--index N] [--sprite X] [--scenes '*'|none|A,B] [--variable V] [--scope scene|global|local] [--confirm]
ACTION: create | rename | duplicate | delete | reorder | set-entry | edit | move-sprite | copy-sprite | set-sprite-scenes | set-variable-scope
This EDITS the project's scenes. To start, stop or switch scenes while testing use gandi scene (singular), which only touches the runner.
${toolText('scene_edit')}
Read gandi guide scenes first.`;
commandHelp.scene = `gandi scene ACTION [SCENE] [--foreground|--background] [--params JSON] [--enabled true|false] [--runner background|host-stage] [--confirm-host-stage]
ACTION: start | stop | show | pause | resume | switch | restart | load | unload | unload-idle | input
Controls which scenes are RUNNING in the runner you test with; it does not change the project. To create, rename or delete scenes use gandi scenes (plural).
${toolText('scene_runtime')}`;
commandHelp.call = `gandi call TOOL --json '{...}' | --json @args.json | --args-file args.json
Call an editor tool by name with raw arguments. Every tool has a regular command; this is for arguments a command does not expose. gandi tools --compact lists the tools, gandi tools NAME shows one schema.`;
commandHelp.install = `gandi install EXACT_EXTENSION_ID
${toolText('add_extension')} Find the id first: gandi extensions WORDS, then gandi extension ID to look at it. After installing, gandi blocks ID --paged lists its blocks.`;
commandHelp.runner = `gandi runner status | reload | close
run, state, assert, view and logs use a background runner: a separate copy of the project, not the editor stage. status: ${toolText('runner_status')} reload: ${toolText('runner_reload')} close: ${toolText('runner_close')}`;
commandHelp.changes = `gandi changes
${toolText('changes_since')} Useful to see what the human edited in the editor while you were working.`;
commandHelp.script = `gandi script PATH --expected-rev REV [--json INPUT | --json @input.json] [--dry-run]
${toolText('run_sandbox_js')} PATH is a file under /自动化/scripts/; REV comes from reading it.`;
if (commandHelp.read) commandHelp.read += `
--output FILE saves the whole content to a local file exactly as it is (no JSON escaping; binary files are decoded) and prints the path, rev and the matching write command. Edit the file, then gandi write REF --file FILE --base-rev REV.`;
if (commandHelp.run) commandHelp.run += `
Flags for the common arguments, so a plain run needs no JSON: --frames N, --stop-after (stopAfter:true), --no-green-flag (greenFlag:false). They may be combined with --json for the rest.`;
if (commandHelp.assert) commandHelp.assert += `
The checks can be plain arguments: gandi assert "score >= 3" "Hero.x > 0" (quote each one). --json '{"checks":[...]}' still works.`;

// Options the per-command help did not mention (found by comparing every command's accepted options with its help).
commandHelp.guide += `
--text prints the guide as plain text instead of JSON (JSON escapes every newline, which hides tables and code). gandi guide index lists every guide by task.`;
commandHelp.run += `
Multi-scene projects: --scene NAME starts from that scene (the green flag is pressed in it); --background A,B also starts those scenes in the background; --scenes adds the scene table to the result. --runner background|host-stage picks where it runs: background (default) is a separate copy and leaves the editor untouched, host-stage takes over the stage the human is looking at and needs --confirm-host-stage.`;
commandHelp.state += `
--scene NAME reads that scene instead of the foreground one (dormant and background scenes work, an unloaded one is E_SCENE_UNLOADED); --scenes adds the scene table.`;
commandHelp.view += `
--scene NAME renders another scene of the background runner (shown for the capture, then restored). After gandi run, gandi view --output shot.png is how you LOOK at the result: camera, layering, lighting and effects are visible only in the picture (gandi guide testing).`;
commandHelp.assert += `
--runner background|host-stage chooses which runner's state is checked (default background).`;

commandHelp.view += `
--text prints the capture as text instead of JSON: a character grid of the picture (--cols N wide, 20..160, default 80) and a legend giving, for every colour, its share of the picture and the box it occupies in px from the picture centre (x right, y up). It is computed from the same pixels as the image, so camera movement, layering and effects show in it; use it when you cannot open an image. Two captures before and after an action are compared by their legends (a camera move shifts every x range by the same amount). --output FILE.png together with --text also saves the image.`;
