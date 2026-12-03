#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {pairingCode, bindingForEndpoint, readBinding, writeBinding, bridgeEndpoint, preparePairingCode, savePairingCode, acquireStartupLock,
    configDir, deviceHubEndpoint, readDeviceSelection, writeDeviceSelection, homeDiagnostics, cliVersion, bindingPath,
    deviceSelectionPath, deviceHubPort, readPairingCode} from '../lib/config.mjs';
import {toolDescriptors, validateToolArgs, requiresBinding, timeoutFor, clampTimeout, MAX_TIMEOUT_MS, contractFingerprint} from '../lib/tool-contract.mjs';
import {pull, push, isBinaryPath, shortPaths} from '../lib/sync.mjs';
import {spawn} from 'node:child_process';
import {startService, stopService, serviceStatus} from '../lib/service.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {createDeviceHub} from '../lib/device-hub.mjs';
import {guides, guideIndex, guideForError} from '../lib/guides.mjs';
import {commandHelp} from '../lib/project-guides.mjs';
import {formatForOutput, decodeImageOutput} from '../lib/image-output.mjs';
import {pngToText, describePicture} from '../lib/image-text.mjs';
import {writeProjectOutput} from '../lib/project-output.mjs';
import {onlineEditorsText, CONNECT_STEP} from '../lib/trusted-sites.mjs';

const HELP_TOPICS = ['game', 'development', 'project', 'examples', 'syntax', 'variables', 'physics', 'lighting', 'particles', 'tilemap',
    'camera-hud', 'scenes', 'performance', 'testing'];
const helpGuideTable = guideIndex.filter(([topic]) => HELP_TOPICS.includes(topic))
    .map(([topic, when]) => `  gandi guide ${topic.padEnd(12)} ${when}`).join('\n');
const commands = `gandi: lets an AI agent build and edit the Gandi 3 (Scratch-compatible) project that is open in the editor
The project is a tree of files: block pages written as JavaScript-looking DSL, sprites, costumes (pixel art as text, svg, png),
sounds, tile maps, physics / light / particle settings. You work on it as a local folder:
  gandi up                 connect (starts the hub, waits for the editor, binds it; safe to repeat). The first time only, the
                           HUMAN opens the editor (${onlineEditorsText}), clicks
                           ${CONNECT_STEP} and approves once.
  gandi pull game          the whole project into ./game (short paths, one file per thing)
  ... edit / create files under ./game with your normal tools ...
  gandi push game          send the changes back: checked first, errors name the local file and line, nothing half-written
  gandi run --frames 120   run it in a background copy, then look: gandi view --output shot.png (or --text), gandi state
  gandi export --output game.sb3 --force
  A reloaded editor tab or a restarted hub is followed automatically; you do not rebind by hand.
Read first (offline, short, written from real mistakes):
${helpGuideTable}
  gandi guide index        the full list: recommended-extensions, organization, layout, project-settings, data-structures,
                           procedures, timing, extensions, organize, frames, comments, score, assertions
Previews, one rule: a command that CHANGES files runs at once and takes --dry-run to preview (patch, edit, arrange, settings, script).
  A command that DELETES or REPLACES does nothing without --confirm and prints what it would do (rm, scenes delete, scenes
  set-variable-scope, restore apply). check validates a draft without writing.
Rules that save a failed attempt:
  - Do not conclude "the CLI cannot do this" from one command: check "What lives where" below and the guide for that area.
    What really is unavailable is listed there.
  - Every command has its own help: gandi COMMAND --help. Exact block syntax in this project: gandi blocks WORD.
  - Errors are JSON with a code; when one names a guide (hint), read it instead of retrying.
  - Some texts name the editor tool behind a command: write_file = gandi write, write_files = gandi push, apply_patch = gandi patch,
    read_file = gandi read, list_scenes = gandi scenes, get_guide = gandi guide, get_blocks_help = gandi blocks,
    run_test_suite = gandi test, runner_reload = gandi runner reload, run_sandbox_js = gandi script, read_state = gandi state.
Install: npm install -g @kukemc/gandi-cli
Start: gandi up [--open]          # all of the below in one command; gandi restart after updating the CLI (E_HUB_OUTDATED)
       gandi start                # idempotent background service; gandi stop closes it (grants are kept)
       # Online editor (${onlineEditorsText}): click Connect CLI once; approve the exact website in the local authorization page.
       # Local HTTP 127.0.0.1 editors authorize once at http://127.0.0.1:17396/authorize.
       gandi editors [--all]; gandi use EDITOR_ID | --origin URL; gandi bind; gandi guide start; gandi doctor
       # Granted editors reconnect across reloads/restarts; no codes or port configuration. Browser local-network permission may be needed.
       # gandi connect remains the foreground/debug mode.
Discover: gandi overview | outline | files [GLOB] [--kind blocks] [--prefix PATH] | read REF [--offset LINE --limit N] [--full]
          gandi read REF --output draft.js   # content to a local file as is, rev on stdout; then write REF --file draft.js --base-rev REV
          gandi grep 'score' [--glob '**/*.js'] [--context 2] [--regex] [--opcode]   # search file contents; files lists, grep searches
          gandi blocks QUERY | extensions [QUERY words] [--limit N --offset N --paged] | extension EXACT_ID | install EXACT_ID
          gandi extension-blocks ID [QUERY words] [--source auto|runtime|static] | extension-sources
          gandi guide TOPIC [--text]   # --text prints the guide as plain text instead of JSON; topics: gandi guide index
Edit:     gandi pull DIR [--force] | push DIR [--dry-run] [--force] [--delete]   # the project as a local folder (guide game)
          gandi check REF --file draft.js | write REF --file draft.js --base-rev REV|null   # binary files (png, wav) are sent as base64
          gandi edit REF --edits-file edits.json --base-rev REV [--dry-run]
          gandi mkdir 'SPRITE/FOLDER/' | patch --file changes.patch [--revs revs.json]
          gandi arrange [PAGE|SPRITE] [--dry-run] [--lost-only] [--undo]   # tidy script layout (grouped, one undo step)
Verify:   gandi tests | test-check --file suite.json [--strict-exit]
          gandi test REF --expected-rev REV [--case NAME] [--strict-exit]
          gandi run [--frames N] [--stop-after] [--no-green-flag] [--json '{...}'] [--scene NAME --background A,B --scenes] | state [--sprite NAME [--locals]] [--engine] [--scene NAME --scenes]
          gandi view [REF] [--output stage.png] [--text] [--scene NAME] | logs | assert "score >= 3" "Hero.x > 0"   # assertions: Scene:Hero.x > 0, "my scene":score == 1
          gandi scene start|stop|show|pause|resume|load|unload|switch|restart|unload-idle|input SCENE [--foreground] [--params JSON] [--enabled false]   # runner only
          gandi scenes [create|rename|duplicate|delete|reorder|set-entry|edit|move-sprite|copy-sprite|set-sprite-scenes|set-variable-scope
                        --scene S --name N --copy-from S --index N --sprite X --scenes '*'|none|A,B --variable V --scope scene|global|local --confirm]   # no action = list scenes
          gandi settings [--set framerate=60 maxClones=unlimited turbo=false stageWidth=640 stageHeight=360 ... [--dry-run]]
          gandi rm PATH... [--confirm]   # delete a sprite (its directory, ending in /), costume, sound, page or page folder; previews without --confirm
          gandi history list [--limit N] | show ID | save [NAME] | restore ID --confirm | delete ID... --confirm
                                    # version history (the editor's 版本历史, browser-local): the only way back after a delete;
                                    # gandi restore list | save | apply ID --confirm is the old spelling and still works
          gandi turn begin [TITLE] | undo [TURN_ID] | list   # undoable AI turns (file edits only; deletes need gandi history restore)
Other:    gandi patch (--file F | --stdin | --from-dir DIR) [--dry-run]   # --from-dir: whole-file replace/add by relative path
          gandi export --output LOCAL.sb3 [--force] [--max-bytes N]
          gandi runner status | reload | close   # the background runner that run / state / assert use
          gandi changes   # files changed since the last call
          gandi script PATH --expected-rev REV [--json INPUT] [--dry-run]   # run a saved automation script (guide scripts)
          gandi operations ID | cancel ID | revoke   # long-running operation status / cancel; revoke this device's pairing
Advanced: gandi tools [--compact] | call TOOL --json '{...}' | connect --new-code
Paths: files prints them as /Scene~id/Sprite~id/name~id.ext. The ~id part contains shell-hostile characters (backtick * ; ] :): leave it out
          when the name is unique at that level, /Scene/Sprite/造型/idle.svg; an ambiguous one fails with the candidates. Quote paths.
What lives where (everything is a file you read, then write back with its rev):
          code           <sprite>/*.js block pages (DSL), page folders ending in /     | sprite.json  name, position, size, costumes list
          variables      <sprite or stage>/variables.json: add, set initial value, rename, remove unused (guide variables)
          costumes/sounds <sprite>/造型/*.svg|png and 声音/*: write_file to create or edit, gandi rm to delete
          collision hull, light, particle emitter, physics, material   <sprite>/装配/<object>/碰撞体|光源|粒子|物理|材质.json
          tile maps      <sprite>/瓦片地图.json: tilesets, tags, maps drawn as character rows (guide tilemap)
          code files     /代码/<name>.<ext> (root) or /代码/<sprite|舞台>/<folders>/<name>.<ext>: write --base-rev null creates any extension (.glsl for shader blocks, .json, .txt ...)
          scene lights/emitters/physics world   stage 场景设置/光照|粒子|物理世界.json   (guide physics|particles|lighting)
          scenes         gandi scenes ...      | project settings  gandi settings   | tests  gandi tests, test
          delete anything  gandi rm PATH... --confirm (sprite, costume, sound, page, folder, asset); write_file never deletes
          particle effects  /粒子效果/<name>~<id>/效果.json, 着色器/<layer>.glsl, 代码/<module>.js; new: /粒子效果/<name>/效果.json {"from":"fire"} (guide particles)
Options: --json-errors write errors to stdout instead of stderr; --json JSON | --json @FILE or --args-file JSON_FILE (PowerShell eats inline quotes: use @FILE); --file INPUT_FILE or --stdin for file content
         --timeout MS|Ns per-call editor timeout (cap 600 s; env GANDI_CLI_TIMEOUT_MS)
Git Bash: a leading-slash REF is rewritten by MSYS; prefix the command with MSYS_NO_PATHCONV=1.
Exit codes: check / test-check / patch --dry-run / call check exit 2 (stderr E_CHECK_INVALID) when valid:false; --strict-exit
         covers the verification commands. Migration switch for old scripts: GANDI_CHECK_EXIT=0 restores exit 0 for valid:false.
Reads emit machine-readable JSON; errors emit {ok:false,error:{code,message,...}} on stderr.`;
const args = process.argv.slice(2);
const command = args.shift() ?? '--help';
const fail = (code, message, details) => { throw {code, message, details}; };
const contentOptions = {'--file': 'value', '--stdin': 'flag'};
const jsonOptions = {'--json': 'value', '--args-file': 'value'};
const commandSchemas = {
    '--help': [{}, 0, 0], help: [{}, 0, 0], connect: [{'--new-code': 'flag', '--legacy': 'flag'}, 0, 0], doctor: [{}, 0, 0],
    start: [{}, 0, 0], stop: [{}, 0, 0], restart: [{}, 0, 0],
    up: [{'--open': 'flag', '--url': 'value', '--origin': 'value', '--wait': 'value'}, 0, 0],
    pull: [{'--force': 'flag'}, 1, 1], push: [{'--force': 'flag', '--dry-run': 'flag', '--delete': 'flag'}, 1, 1],
    editors: [{'--all': 'flag'}, 0, 0], use: [{'--origin': 'value'}, 0, 1], revoke: [{}, 0, 0],
    bind: [{}, 0, 0], guide: [{'--text': 'flag'}, 0, 1], tools: [{'--compact': 'flag'}, 0, 1], overview: [{}, 0, 0],
    files: [{...jsonOptions, '--prefix': 'value', '--kind': 'value', '--exclude': 'value', '--include-rig': 'flag', '--compact': 'flag', '--limit': 'value',
        '--offset': 'value', '--cursor': 'value', '--sort': 'value'}, 0, 1], outline: [jsonOptions, 0, 0],
    scenes: [{...jsonOptions, '--scene': 'value', '--name': 'value', '--copy-from': 'value', '--index': 'value', '--sprite': 'value',
        '--scenes': 'value', '--variable': 'value', '--scope': 'value', '--confirm': 'flag'}, 0, 1],
    grep: [{...jsonOptions, '--opcode': 'flag', '--glob': 'value', '--prefix': 'value', '--kind': 'value', '--limit': 'value', '--cursor': 'value',
        '--context': 'value', '--regex': 'flag', '--case-sensitive': 'flag', '--files': 'flag', '--count': 'flag'}, 0, 1],
    rm: [{'--confirm': 'flag', '--no-restore-point': 'flag'}, 1, 64], restore: [{'--confirm': 'flag'}, 1, 2],
    history: [{'--confirm': 'flag', '--limit': 'value'}, 1, 501],
    read: [{'--offset': 'value', '--limit': 'value', '--full': 'flag', '--output': 'value'}, 1, 1], 
    blocks: [{'--limit': 'value', '--offset': 'value', '--paged': 'flag', '--dsl': 'flag'}, 1, 32],
    extensions: [{'--limit': 'value', '--offset': 'value', '--paged': 'flag', '--source': 'value', '--tag': 'value',
        '--loaded': 'flag', '--unloaded': 'flag', '--search-in': 'value', '--include-hidden': 'flag'}, 0, 256],
    extension: [{}, 1, 1], install: [{}, 1, 1], runner: [{}, 1, 1], changes: [{}, 0, 0],
    script: [{...jsonOptions, '--expected-rev': 'value', '--dry-run': 'flag'}, 1, 1],
    'extension-blocks': [{'--limit': 'value', '--offset': 'value', '--source': 'value'}, 1, 257],
    'extension-sources': [{}, 0, 0],
    check: [{...contentOptions, '--strict-exit': 'flag', '--baseline': 'flag'}, 1, 1], write: [{...contentOptions, '--base-rev': 'value'}, 1, 1], mkdir: [{}, 1, 1],
    edit: [{...jsonOptions, '--edits-file': 'value', '--base-rev': 'value', '--dry-run': 'flag'}, 1, 1],
    arrange: [{'--dry-run': 'flag', '--lost-only': 'flag', '--undo': 'flag'}, 0, 1],
    tests: [{}, 0, 0], test: [{'--expected-rev': 'value', '--case': 'value', '--strict-exit': 'flag'}, 1, 1],
    'test-check': [{...contentOptions, '--strict-exit': 'flag'}, 0, 0],
    patch: [{...contentOptions, '--revs': 'value', '--dry-run': 'flag', '--from-dir': 'value'}, 0, 0], run: [{...jsonOptions, '--frames': 'value', '--stop-after': 'flag', '--no-green-flag': 'flag', '--strict-exit': 'flag', '--scene': 'value', '--background': 'value', '--scenes': 'flag', '--runner': 'value',
        '--confirm-host-stage': 'flag'}, 0, 0],
    state: [{...jsonOptions, '--sprite': 'value', '--locals': 'flag', '--scene': 'value', '--scenes': 'flag', '--engine': 'flag'}, 0, 0],
    scene: [{...jsonOptions, '--foreground': 'flag', '--background': 'flag', '--params': 'value', '--enabled': 'value', '--runner': 'value',
        '--confirm-host-stage': 'flag'}, 1, 2],
    settings: [{'--set': 'value', '--dry-run': 'flag'}, 0, 16], turn: [{}, 1, 2], view: [{...jsonOptions, '--output': 'value', '--scene': 'value', '--text': 'flag', '--cols': 'value'}, 0, 1], logs: [{...jsonOptions, '--runner': 'value'}, 0, 0],
    export: [{'--output': 'value', '--max-bytes': 'value', '--force': 'flag'}, 0, 0],
    operations: [{}, 0, 1], cancel: [{}, 1, 1],
    assert: [{...jsonOptions, '--strict-exit': 'flag', '--runner': 'value'}, 0, 100], call: [jsonOptions, 1, 1]
};
const parsed = new Map();
const positional = [];
/** --timeout accepts ms, or seconds with an s suffix; GANDI_CLI_TIMEOUT_MS is the default. Capped at MAX_TIMEOUT_MS. */
/** Commands that never send an editor request: a bad timeout setting must not stop them (doctor reports it as a warning). */
const NO_EDITOR_COMMANDS = new Set(['--help', 'help', 'connect', 'start', 'stop', 'restart', 'doctor', 'guide', 'tools', 'editors', 'use', 'revoke']);
const timeoutProblem = () => {
    try { timeoutOverride(); return null; } catch (error) { return error.message; }
};
const timeoutOverride = () => {
    const raw = parsed.get('--timeout') ?? process.env.GANDI_CLI_TIMEOUT_MS;
    if (raw === undefined || raw === '') return undefined;
    const match = /^(\d+(?:\.\d+)?)(s|ms)?$/.exec(String(raw).trim());
    const ms = match ? Number(match[1]) * (match[2] === 's' ? 1000 : 1) : NaN;
    if (!Number.isFinite(ms) || ms < 1000 || ms > MAX_TIMEOUT_MS)
        fail('E_ARGS', `Timeout must be between 1000 and ${MAX_TIMEOUT_MS} ms (use e.g. 90000 or 90s)`);
    return clampTimeout(ms);
};
/** MSYS/Git Bash rewrites a leading-slash argument such as /sprite/main.js into C:/Program Files/Git/sprite/main.js. */
const GIT_MSYS_PREFIX = /^[A-Za-z]:[\\/]Program Files[\\/]Git[\\/]/;
/** Commands whose positional arguments are virtual path refs; grep/find patterns, block and extension queries are free text. */
const PATH_REF_COMMANDS = new Set(['read', 'check', 'write', 'mkdir', 'edit', 'test', 'arrange', 'rm', 'script', 'view']);
/** Local directories, not virtual refs: an absolute Windows path is expected there. */
const LOCAL_PATH_COMMANDS = new Set(['pull', 'push']);
const rejectMsysPath = (value, isPathRef = true) => {
    if (typeof value !== 'string') return;
    // The Program Files/Git prefix is unmistakable MSYS output, whatever the argument is for.
    const strict = GIT_MSYS_PREFIX.test(value);
    if (!strict && !(isPathRef && process.env.MSYSTEM && /^[A-Za-z]:[\\/]/.test(value))) return;
    const restored = strict ? '/' + value.replace(GIT_MSYS_PREFIX, '').replace(/\\/g, '/') : null;
    if (strict) {
        fail('E_MSYS_PATH', `Argument ${JSON.stringify(value)} was rewritten by MSYS path conversion` +
            `; the original was probably ${JSON.stringify(restored)}` +
            '. Re-run with MSYS_NO_PATHCONV=1 (or write the ref without a leading slash, or use a quoted //path)',
        {received: value, restored, fix: 'MSYS_NO_PATHCONV=1 gandi ...'});
    }
    fail('E_MSYS_PATH', `Argument ${JSON.stringify(value)} looks like a Windows local path; virtual paths start with /. ` +
        'If Git Bash rewrote it, set MSYS_NO_PATHCONV=1 (or write the ref without a leading slash, or use a quoted //path)',
    {received: value, fix: 'MSYS_NO_PATHCONV=1 gandi ...'});
};
const parseCommand = () => {
    const schema = Object.hasOwn(commandSchemas, command) ? commandSchemas[command] : null;
    const moved = {find: 'gandi files GLOB', search: 'gandi grep QUERY (--opcode for a block opcode)'}[command];
    if (!schema) fail('E_COMMAND', moved ? `gandi ${command} was merged: use ${moved}` : `Unknown command: ${command}. Run gandi --help`);
    const options = {...schema[0], '--help': 'flag', '--timeout': 'value', '--json-errors': 'flag'};
    let literal = false;
    for (let index = 0; index < args.length; index++) {
        const item = args[index];
        if (item === '--' && !literal) { literal = true; continue; }
        if (literal || !item.startsWith('-')) { positional.push(item); continue; }
        if (!Object.hasOwn(options, item)) fail('E_ARGS', `Unknown option ${item} for ${command}`);
        if (parsed.has(item)) fail('E_ARGS', `Duplicate option ${item}`);
        if (options[item] === 'flag') parsed.set(item, true);
        else {
            const value = args[++index];
            if (value === undefined || value.startsWith('--')) fail('E_ARGS', `${item} requires a value`);
            if (value.length === 0) fail('E_ARGS', `${item} requires a nonempty value`);
            parsed.set(item, value);
        }
    }
    for (const [left, right] of [['--file', '--stdin'], ['--json', '--args-file'], ['--loaded', '--unloaded'],
        ['--edits-file', '--json'], ['--edits-file', '--args-file']])
        if (parsed.has(left) && parsed.has(right)) fail('E_ARGS', `${left} and ${right} are mutually exclusive`);
    // validate --timeout / GANDI_CLI_TIMEOUT_MS before any network traffic, but only where an editor request will use it
    if (!NO_EDITOR_COMMANDS.has(command) && !parsed.has('--help')) timeoutOverride();
    if (!LOCAL_PATH_COMMANDS.has(command)) for (const value of positional) rejectMsysPath(value, PATH_REF_COMMANDS.has(command));
    rejectMsysPath(parsed.get('--prefix'), true);
    if (!parsed.has('--help') && (positional.length < schema[1] || positional.length > schema[2]))
        fail('E_ARGS', `${command} expects ${schema[1] === schema[2] ? schema[1] : `${schema[1]}–${schema[2]}`} positional arguments`);
};
const option = key => parsed.get(key);
const flag = key => parsed.has(key);
const readStdin = async () => {
    if (process.stdin.isTTY) fail('E_INPUT', 'Stdin is a terminal; pass --file PATH instead');
    const chunks = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
        bytes += chunk.length;
        if (bytes > 12 * 1024 * 1024) fail('E_INPUT', 'Stdin exceeds the 12 MiB byte limit');
        chunks.push(chunk);
    }
    try { return new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)); }
    catch { fail('E_INPUT', 'Stdin must contain valid UTF-8'); }
};
const readUtf8 = file => {
    try { return new TextDecoder('utf-8', {fatal: true}).decode(fs.readFileSync(file)); }
    catch (error) { if (error instanceof TypeError) fail('E_INPUT', 'Input file must contain valid UTF-8'); throw error; }
};
const fileContent = async () => {
    // a costume or sound file goes to the editor as base64, like every binary virtual file
    if (option('--file') && isBinaryPath(option('--file'))) return fs.readFileSync(option('--file')).toString('base64');
    if (option('--file')) return readUtf8(option('--file'));
    if (flag('--stdin')) return readStdin();
    fail('E_INPUT', 'Pass --file PATH or --stdin for content (do not guess or silently use an empty string)');
};
const parseObject = text => {
    let data;
    try { data = JSON.parse(text); } catch (error) { fail('E_JSON', error.message); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) fail('E_JSON', 'Expected a JSON object');
    return data;
};
// --json '@file.json' reads the object from a file (PowerShell strips the quotes of inline JSON)
const inputArgs = () => option('--json') ? parseObject(option('--json').startsWith('@') ? readUtf8(option('--json').slice(1)) : option('--json')) :
    option('--args-file') ? parseObject(readUtf8(option('--args-file'))) : {};
const deviceRequest = async (route, method = 'GET', body) => {
    const credential = pairingCode(); // a missing credential file is its own error, not "hub unreachable"
    let response;
    try {response = await fetch(deviceHubEndpoint() + route, {method,
        headers: {Authorization: `Bearer ${credential}`, ...(body === undefined ? {} : {'Content-Type': 'application/json'})},
        ...(body === undefined ? {} : {body: JSON.stringify(body)}),
        signal: AbortSignal.timeout(5000)});}
    catch (cause) {fail('E_NO_DEVICE_HUB', `Device hub not reachable at ${deviceHubEndpoint()}; start gandi connect on this computer`,
        {hubEndpoint: deviceHubEndpoint(), cause: cause?.cause?.code ?? cause?.name});}
    const data = await response.json(); if (!data.ok) throw data.error; return data.result;
};
/** Unauthenticated, read-only hub identity (version, contract fingerprint, state directory); null when unreachable or too old. */
const hubInfo = async () => {
    try {
        const response = await fetch(`${deviceHubEndpoint()}/info`, {signal: AbortSignal.timeout(2000)});
        const data = await response.json();
        return data?.ok ? data.result : null;
    } catch { return null; }
};
const samePath = (left, right) => typeof left === 'string' && typeof right === 'string' &&
    (process.platform === 'win32' ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase() : path.resolve(left) === path.resolve(right));
const WRONG_HOME_HINT = 'hub 可能由另一个 HOME 启动（GANDI_CLI_HOME 或 profile 不同）：本 CLI 读取的凭据与运行中 hub 的不一致。运行 gandi doctor 对比 hub 的 stateDir 与本机 configDir，然后把 GANDI_CLI_HOME 设成同一个目录。';
/** Connection failures carry enough context to tell "wrong HOME" from "hub down" from "no credential file". */
const diagnoseConnection = async error => {
    const code = error?.code;
    if (!['E_AUTH', 'E_NO_DEVICE_HUB', 'E_NO_CREDENTIAL', 'E_NO_BRIDGE'].includes(code)) return error;
    const details = {...(error.details ?? {}), ...homeDiagnostics()};
    let hint;
    if (code === 'E_NO_CREDENTIAL') hint = '没找到凭据文件。若 hub 是由另一个 HOME 启动的，请设置同样的 GANDI_CLI_HOME；否则先运行 gandi start（后台）或 gandi connect。';
    else if (code === 'E_NO_DEVICE_HUB') hint = 'hub 不可达（没有进程在监听）。先运行 gandi start（后台服务），或 gandi connect 并保持该终端运行。';
    else if (code === 'E_AUTH') {
        hint = WRONG_HOME_HINT;
        const info = await hubInfo();
        if (info) Object.assign(details, {hubStateDir: info.stateDir, sameHome: samePath(info.stateDir, configDir())});
    }
    return {code, message: error.message, path: error.path, details: {...details, ...(hint ? {hint} : {})}};
};
const latestEditor = list => list.map((value, index) => [value, index])
    .sort((left, right) => (left[0].touched ?? 0) - (right[0].touched ?? 0) || left[1] - right[1]).at(-1)?.[0];
const deviceEditors = async ({all = false} = {}) => {
    const editors = (await deviceRequest('/editors')).editors;
    return all ? editors : editors.filter(item => item.paired !== false);
};
const resolveDeviceTarget = async () => {
    if (process.env.GANDI_CLI_ENDPOINT || process.env.GANDI_CLI_HTTP_PORT) return;
    const selection = readDeviceSelection();
    let editors;
    try {editors = await deviceEditors();} catch (error) {
        if (selection || error?.code !== 'E_NO_DEVICE_HUB') throw error;
        return; // Explicit legacy bridges remain compatible.
    }
    const available = editors.filter(item => item.paired);
    const matches = selection ? available.filter(item => item.editorId === selection.editorId && item.origin === selection.origin) : [];
    if (matches.length > 1) fail('E_EDITOR_AMBIGUOUS', 'Duplicate editor identities; close the duplicate editor and select again');
    let target = matches[0] ?? null;
    if (selection && !target) {
        // The tab was reloaded: the hub links the new page to the id it had before (same origin, the old page gone).
        const successors = available.filter(item => item.origin === selection.origin && item.lineage?.includes(selection.editorId));
        if (successors.length === 1) {
            target = successors[0];
            console.error('gandi: the editor tab was reloaded; following it');
        } else fail('E_PROJECT_CHANGED', 'The selected editor tab was closed. Run gandi up to connect to the open one (or gandi editors, gandi use ID)',
            {reason: 'editor-closed', open: available.map(item => ({editorId: item.editorId, origin: item.origin, title: item.title}))});
    }
    if (!selection && available.length === 1) target = available[0];
    if (!target) fail(available.length ? 'E_EDITOR_REQUIRED' : 'E_NO_EDITOR',
        available.length ? 'Multiple editors are open; select one explicitly with gandi use ID' : 'Open an editor and authorize this device once');
    writeDeviceSelection({editorId: target.editorId, origin: target.origin, endpoint: target.endpoint});
};
const status = async () => {
    await resolveDeviceTarget();
    let response;
    const credential = pairingCode();
    try { response = await fetch(`${bridgeEndpoint()}/status`, {headers: {Authorization: `Bearer ${credential}`}, signal: AbortSignal.timeout(3000)}); }
    catch { fail('E_NO_BRIDGE', 'Start `gandi connect` in a separate terminal on this computer'); }
    const data = await response.json();
    if (!data.ok) throw data.error;
    return data.result;
};
/** The hub validates with the contract it was started with; a newer CLI needs a restarted hub. */
const hubOutdated = async () => {
    const info = await hubInfo();
    return info && info.contract !== contractFingerprint ? info : null;
};
/** Why a bound request was refused, in terms of what the agent should do next. */
const projectChanged = (status, binding) => {
    const recovered = status?.project?.recovered;
    if (recovered) return {code: 'E_PROJECT_CHANGED', message: `The editor tab was reloaded and restored this project from a snapshot ` +
        `that lacks your last ${recovered.missing} change(s). Run gandi bind to continue from it, then gandi push --force to send ` +
        'your local folder again', details: {reason: 'restored-incomplete', missing: recovered.missing}};
    return {code: 'E_PROJECT_CHANGED', message: binding?.project && status?.project?.key && status.project.key !== binding.project ?
        'The editor now holds a different project (a file was opened or a new project started). Run gandi bind to work on it' :
        'The editor session changed. Run gandi bind (or gandi up) again', details: {reason: 'project-changed'}};
};
const request = async (method, params = {}, {session, retried = false} = {}) => {
    // Receipts belong to the original child/session even after its editor disconnects.
    if (!['operation_status', 'cancel_operation'].includes(method)) await resolveDeviceTarget();
    params = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined));
    validateToolArgs(method, params);
    const write = requiresBinding(method, params);
    let binding = write && !session ? bindingForEndpoint() : null;
    if (write && !session && !binding) {
        // Bound to a tab that has since been reloaded (a new bridge): carry the binding over when the new page holds the
        // same project (its identity key), never onto a different one.
        const previous = readBinding();
        if (previous?.project) {
            let current = null;
            try { current = await status(); } catch { /* reported as not bound */ }
            if (current?.paired && !current.loading && current.session && current.project?.key === previous.project && !current.project.recovered) {
                binding = {...previous, session: current.session, generation: current.generation, endpoint: bridgeEndpoint(),
                    boundAt: new Date().toISOString()};
                writeBinding(binding);
                console.error('gandi: the editor tab was reloaded and still holds the same project; rebound automatically');
            } else if (current?.paired) throw projectChanged(current, previous);
        }
    }
    const bound = session ?? binding?.session;
    if (write && !bound) fail('E_NOT_BOUND', 'This command changes the project: run gandi up (or gandi bind) first to pin the open project');
    const credential = pairingCode();
    const timeoutMs = timeoutOverride();
    let response;
    try { response = await fetch(`${bridgeEndpoint()}/call`, {method: 'POST',
        headers: {Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json'},
        body: JSON.stringify({method, args: params, session: bound, ...(timeoutMs ? {timeoutMs} : {})}),
        signal: AbortSignal.timeout((timeoutMs ?? timeoutFor(method, params)) + 120000 + 5000)}); }
    catch (error) {
        if (error?.name === 'TimeoutError' || error?.name === 'AbortError') fail('E_TRANSPORT_TIMEOUT',
            'Bridge response deadline reached; operation outcome may be unknown. Query gandi operations before any retry.');
        fail('E_NO_BRIDGE', 'Bridge connection failed; an in-flight operation may have applied effects. Start/check `gandi connect`, then query operations before retrying.');
    }
    const data = await response.json();
    if (data.ok) return data.result;
    const error = data.error ?? {};
    // Refused before it reached the editor (the session changed: tab reloaded, bridge reconnected). If the editor still
    // holds the same project (same identity key), pin the new session and send the same request once more.
    if (error.code === 'E_PROJECT_CHANGED' && error.details?.dispatched === false && binding && !retried) {
        let current = null;
        try { current = await status(); } catch { /* reported below */ }
        if (current?.paired && !current.loading && current.session && binding.project && current.project?.key === binding.project &&
            !current.project.recovered) {
            writeBinding({...binding, session: current.session, generation: current.generation, boundAt: new Date().toISOString()});
            console.error('gandi: the editor reconnected with the same project; rebound automatically');
            return request(method, params, {retried: true});
        }
        throw projectChanged(current, binding);
    }
    if (['E_ARGS', 'E_TOOL'].includes(error.code)) {
        const old = await hubOutdated();
        if (old) throw {code: 'E_HUB_OUTDATED', message: `The running CLI hub is older than this CLI (contract ${old.contract ?? 'unknown'}, ` +
            `this CLI ${contractFingerprint}), so it rejects this request. Run gandi restart (or gandi up), then retry`,
        details: {cause: error, fix: 'gandi restart'}};
    }
    throw error;
};
/** list_files answers an array, or {files, hidden, hint} when rig files were left out; scripts always get the array. */
// name, or name~id, or name.ext against name~id.ext (the id is at most 6 characters, each escaped to at most 3)
const sameSegment = (written, canonical) => {
    if (written === canonical) return true;
    for (let dot = written.length; dot > 0; dot = written.lastIndexOf('.', dot - 1)) {
        const name = written.slice(0, dot), extension = written.slice(dot);
        const middle = canonical.length - name.length - 1 - extension.length;
        if (canonical.startsWith(`${name}~`) && canonical.endsWith(extension) && middle >= 1 && middle <= 18) return true;
    }
    return false;
};
const sameRef = (written, canonical) => { const a = written.split('/'), b = canonical.split('/');
    return a.length === b.length && a.every((part, index) => sameSegment(part, b[index])); };
const fileList = result => Array.isArray(result) ? result : Array.isArray(result?.files) ? result.files : result;
/** One stderr line for compile warnings / notes on a write receipt (write, edit, patch); stdout JSON stays complete. */
const reportWarnings = result => {
    const entries = [result, ...(Array.isArray(result?.files) ? result.files : [])];
    const warnings = entries.flatMap(item => Array.isArray(item?.warnings) ? item.warnings : []);
    const notes = entries.flatMap(item => Array.isArray(item?.notes) ? item.notes : []);
    if (!warnings.length && !notes.length) return;
    const shown = warnings.slice(0, 3).map(item => item?.code ? `${item.code}${item.line ? ` (line ${item.line})` : ''}` :
        String(item?.message ?? item));
    const parts = [];
    if (warnings.length) parts.push(`${warnings.length} warning(s): ${shown.join(', ')}${warnings.length > shown.length ? ', ...' : ''}`);
    if (notes.length) parts.push(`${notes.length} note(s)`);
    console.error(`gandi: ${parts.join('; ')} -- see warnings/notes in the JSON on stdout`);
};
/** check / patch --dry-run: nothing was written, so say "would still warn" rather than reporting a write. */
const reportCheckWarnings = result => {
    const entries = [result, ...(Array.isArray(result?.files) ? result.files : [])];
    const warnings = entries.flatMap(item => Array.isArray(item?.warnings) ? item.warnings : []);
    const notes = entries.flatMap(item => Array.isArray(item?.notes) ? item.notes : []);
    if (!warnings.length && !notes.length) return;
    const shown = warnings.slice(0, 3).map(item => item?.code ? `${item.code}${item.line ? ` (line ${item.line})` : ''}` :
        String(item?.message ?? item));
    const parts = [];
    if (warnings.length) parts.push(`${warnings.length} warning(s): ${shown.join(', ')}${warnings.length > shown.length ? ', ...' : ''}`);
    if (notes.length) parts.push(`${notes.length} note(s)`);
    console.error(`gandi: check passed with ${parts.join('; ')} -- see warnings/notes in the JSON on stdout`);
};
const first = () => positional[0] || fail('E_ARGS', `${command} needs a virtual file or query; try gandi --help`);
const isSemanticFailure = value => {
    const intentionalFilter = command === 'test' && value?.scope?.fullSuite === false &&
        value?.scope?.excludedCases === value?.summary?.skipped &&
        Array.isArray(value?.scope?.caseNames) && value.scope.caseNames.length > 0;
    const hasFailures = summary => (intentionalFilter ? ['failed', 'errors'] : ['failed', 'errors', 'skipped']).some(key =>
        Array.isArray(summary?.[key]) ? summary[key].length > 0 : Number(summary?.[key]) > 0);
    return value?.valid === false || value?.passed === false || Number(value?.failed) > 0 ||
        value?.conditionMet === false || value?.errors?.length > 0 ||
        (command === 'test' && (value?.passed !== true || value?.complete === false || value?.partial === true ||
            hasFailures(value) || hasFailures(value?.summary)));
};
/** Validation-style results whose valid:false must not look like success: check, test-check, patch --dry-run, and call of the same tools. */
const isValidationCommand = () => rmPreview || command === 'check' || command === 'test-check' || (command === 'patch' && flag('--dry-run')) ||
    (command === 'call' && (callMethod === 'check' || callMethod === 'validate_test_suite' ||
        (callMethod === 'apply_patch' && callArgs?.dryRun === true)));
let rmPreview = false;
let callMethod;
let callArgs;
const output = value => {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
    const checkInvalid = isValidationCommand() && value?.valid === false;
    if (checkInvalid && !flag('--strict-exit')) {
        if (process.env.GANDI_CHECK_EXIT === '0') {
            // migration switch: old scripts keep exit 0; say once that this is the deprecated behaviour
            console.error('gandi: valid:false exits 2 by default now; GANDI_CHECK_EXIT=0 keeps the old exit 0 for existing scripts ' +
                '(temporary: switch them to check the JSON or the exit code, then unset it)');
        } else {
            // a verification command: an invalid draft must not look like success to scripts (stdout JSON is unchanged).
            if (!args.includes('--json-errors')) console.error(JSON.stringify({ok: false, error: {code: 'E_CHECK_INVALID',
                message: `${command === 'call' ? callMethod : command} found problems (valid:false); see diagnostics in the JSON on stdout`,
                details: {valid: false, diagnostics: Array.isArray(value.diagnostics) ? value.diagnostics.length : undefined,
                    legacy: 'GANDI_CHECK_EXIT=0 restores exit 0 for old scripts'}}}));
            process.exitCode = 2;
        }
    } else if (flag('--strict-exit') && isSemanticFailure(value)) {
        if (!args.includes('--json-errors')) console.error(JSON.stringify({ok:false,error:{code:'E_VERIFICATION_FAILED',
            message:`${command} completed but semantic verification failed`, details:{failed:value.failed,
                valid:value.valid, passed:value.passed, summary:value.summary,
                conditionMet:value.conditionMet, stopReason:value.stopReason}}}));
        process.exitCode = 2;
    }
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Pin the selected editor's current session (and the identity of the project it holds). */
const bindEditor = async () => {
    // Right after a refresh or gandi use the tab may still be loading or may have just reset its session;
    // wait briefly and retry once instead of surfacing a transient E_PROJECT_CHANGED.
    const bindOnce = async () => {
        let s = await status();
        for (let attempt = 0; s.paired && s.loading && attempt < 60; attempt++) { await sleep(500); s = await status(); }
        if (!s.paired || !s.session) fail('E_NO_EDITOR', 'Open an editor and connect the authorized device before binding');
        if (s.loading) fail('E_PROJECT_LOADING', 'Project is still loading after 30 s; wait for it to finish, then run gandi bind again');
        const overview = await request('get_overview', {}, {session: s.session});
        return {s, overview};
    };
    let bound;
    let retried = null;
    const before = bindingForEndpoint();
    try { bound = await bindOnce(); }
    catch (error) {
        if (error?.code !== 'E_PROJECT_CHANGED' && error?.code !== 'E_PROJECT_LOADING') throw error;
        await sleep(600);
        retried = {reason: error.code, previous: before ? {session: before.session, generation: before.generation} : null};
        try { bound = await bindOnce(); }
        catch (again) {
            if (again?.code === 'E_PROJECT_CHANGED') fail('E_PROJECT_CHANGED', 'The editor kept resetting its project session while binding (reload in progress?); wait a moment and run gandi bind again');
            throw again;
        }
    }
    writeBinding({session: bound.s.session, generation: bound.s.generation, endpoint: bridgeEndpoint(),
        ...(bound.s.project?.key ? {project: bound.s.project.key} : {}), boundAt: new Date().toISOString()});
    if (retried) retried.current = {session: bound.s.session, generation: bound.s.generation};
    return {...bound, retried};
};
const EDITOR_URL = 'https://gandi.kuke.ink/editor/';
const openBrowser = url => {
    const [program, ...rest] = process.platform === 'win32' ? ['cmd', '/c', 'start', '""', url] :
        process.platform === 'darwin' ? ['open', url] : ['xdg-open', url];
    try { spawn(program, rest, {detached: true, stdio: 'ignore', windowsHide: true}).unref(); return true; } catch { return false; }
};
/**
 * gandi up: everything between "nothing is running" and "bound to the open project", idempotent.
 * The only step a human must do is in the browser (open the editor, click Connect CLI and approve once); up says so
 * and waits for it.
 */
const up = async () => {
    const steps = [];
    const outdated = await hubOutdated();
    if (outdated) { await stopService(); steps.push('restarted an outdated CLI hub'); }
    const service = await startService();
    if (service.started) steps.push('started the CLI hub');
    const waitSeconds = option('--wait') !== undefined ? Number(option('--wait')) : 180;
    if (!Number.isFinite(waitSeconds) || waitSeconds < 0) fail('E_ARGS', '--wait takes seconds (0 = do not wait)');
    let wanted = null;
    if (option('--origin')) { try { wanted = new URL(option('--origin')).origin; } catch { fail('E_ARGS', '--origin must be a URL'); } }
    const url = option('--url') ?? EDITOR_URL;
    if (flag('--open')) { openBrowser(url); steps.push(`opened ${url}`); }
    const deadline = Date.now() + waitSeconds * 1000;
    const waitRequestId = crypto.randomUUID().replace(/-/g, '');
    let waitingSignaled = false;
    let lastSignalAt = 0;
    let told = false;
    let editors;
    try {
        for (;;) {
            editors = (await deviceEditors()).filter(item => item.paired && (!wanted || item.origin === wanted));
            if (editors.length || Date.now() >= deadline) break;
            if (!waitingSignaled || Date.now() - lastSignalAt >= 5000) {
                waitingSignaled = true;
                lastSignalAt = Date.now();
                await deviceRequest('/service/wait-editor', 'POST', {active: true, requestId: waitRequestId}).catch(() => {});
            }
            if (!told) {
                told = true;
                const where = option('--url') ? url : onlineEditorsText;
                console.error(`gandi: waiting for an editor (up to ${waitSeconds} s). The human opens ${where} (or a local editor) and clicks ` +
                    `${CONNECT_STEP}, then approves once. A local http://127.0.0.1 editor authorizes at ` +
                    `${service.authorizationURL}. Already-approved tabs connect by themselves.`);
            }
            await sleep(1000);
        }
    } finally {
        if (waitingSignaled) {
            await deviceRequest('/service/wait-editor', 'POST', {active: false, requestId: waitRequestId}).catch(() => {});
        }
    }
    if (!editors.length) fail('E_NO_EDITOR', `No editor connected within ${waitSeconds} s`, {
        human: `Open ${option('--url') ? url : onlineEditorsText} on this computer, click ${CONNECT_STEP} and approve; a local http://127.0.0.1 editor authorizes once at ${service.authorizationURL}`,
        then: 'gandi up'});
    const selection = readDeviceSelection();
    const followed = selection && editors.find(item => item.editorId === selection.editorId ||
        (item.origin === selection.origin && item.lineage?.includes(selection.editorId)));
    const target = followed ?? (editors.length === 1 ? editors[0] : latestEditor(editors));
    if (!followed && editors.length > 1) steps.push(`${editors.length} editors are open; chose the most recently connected (${target.title}). gandi editors / gandi use ID picks another`);
    writeDeviceSelection({editorId: target.editorId, origin: target.origin, endpoint: target.endpoint});
    const bound = await bindEditor();
    const overview = bound.overview ?? {};
    return {ready: true, editor: {editorId: target.editorId, origin: target.origin, title: target.title}, ...(steps.length ? {steps} : {}),
        project: {files: overview.total, byKind: overview.byKind, ...(overview.scenes ? {scenes: overview.scenes} : {}),
            ...(overview.installedExtensions ? {installedExtensions: overview.installedExtensions} : {})},
        next: ['gandi pull ./game        the whole project as local files (edit them with your normal tools)',
            'gandi push ./game        send your changes back (checked first; errors name file and line)',
            'gandi run --frames 120; gandi view --output shot.png   run it and look',
            'gandi guide game        building a whole game, step by step']};
};
try {
    parseCommand();
    if (command === '--help' || command === 'help' || flag('--help')) {
        // per-command help, plus what every command of that kind accepts, so no accepted option is undocumented
        const accepted = commandSchemas[command]?.[0] ?? {};
        console.log(!commandHelp[command] ? commands : [commandHelp[command],
            ...(Object.hasOwn(accepted, '--json') ? ['Arguments as JSON instead of flags: --json \'{...}\', --json @FILE (PowerShell eats inline quotes) or --args-file FILE.'] : []),
            ...(Object.hasOwn(accepted, '--file') ? ['Content: --file PATH, or --stdin to read it from standard input.'] : []),
            ...(NO_EDITOR_COMMANDS.has(command) ? [] : ['Every editor command: --timeout MS|Ns (cap 600 s), --json-errors (errors on stdout instead of stderr).'])].join('\n'));
    }
    else if (command === 'start') output(await startService());
    else if (command === 'stop') output(await stopService());
    else if (command === 'connect') {
        const unlock = acquireStartupLock();
        let bridge;
        let established = false;
        try {
            const code = preparePairingCode({rotate: flag('--new-code')});
            const legacy = flag('--legacy') || process.env.GANDI_CLI_WS_PORT !== undefined || process.env.GANDI_CLI_HTTP_PORT !== undefined;
            bridge = legacy ? createBridge({code, allowLegacyGeneration: false}) : createDeviceHub({code, stateDir: configDir(), port: deviceHubPort()});
            await bridge.ready;
            if (readPairingCode() !== code) savePairingCode(code); // publish new/rotated credentials only after BOTH ports are owned
            established = true;
            const release = () => { unlock(); process.removeListener('exit', release); };
            process.once('exit', release);
            const shutdown = () => { void bridge.close().finally(release); };
            process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
            if (!legacy) console.error(`Gandi CLI hub ready: ${bridge.endpoint}\nIn the editor (${onlineEditorsText}) click ${CONNECT_STEP} and authorize the website once. Browser local-network permission may also be required.\nLocal HTTP editors retain device authorization at ${bridge.authorizationURL}.\nUse gandi editors; gandi use EDITOR_ID; gandi bind. Foreground mode: leave this terminal running; use gandi start for background mode.`);
            else console.error(`Gandi bridge listening on 127.0.0.1:${bridge.wss.address().port} (editor), ${bridge.http.address().port} (CLI).\nHuman: enter this pairing code in the editor Settings > Local MCP: ${code}\nLeave this terminal running; use gandi doctor, gandi bind, gandi guide start in another terminal.`);
        } catch (error) { await bridge?.close(); throw error; }
        finally { if (!established) unlock(); }
    } else if (command === 'editors') output({editors: await deviceEditors({all: flag('--all')})});
    else if (command === 'use') {
        if (flag('--origin') === (positional.length > 0)) fail('E_ARGS', 'Pass exactly one of EDITOR_ID or --origin URL');
        const editors = await deviceEditors();
        let target;
        let selection = {selectedBy: 'editor-id'};
        if (flag('--origin')) {
            let wanted;
            try { wanted = new URL(option('--origin')).origin; } catch { fail('E_ARGS', '--origin must be a URL such as http://127.0.0.1:5173'); }
            // A refreshed tab gets a new editorId; --origin follows it without copying the new id.
            const sameOrigin = editors.filter(item => item.paired && item.origin === wanted);
            target = latestEditor(sameOrigin);
            if (!target) fail('E_NOT_FOUND', `No paired editor with origin ${wanted}; run gandi editors`);
            selection = {selectedBy: 'latest-connection',
                alsoPaired: sameOrigin.filter(item => item !== target).map(item => ({editorId: item.editorId, title: item.title, touched: item.touched}))};
            if (selection.alsoPaired.length) selection.warning = selection.alsoPaired.length + ' other paired tab(s) share this origin; ' +
                'the most recently connected one was chosen. Use gandi use EDITOR_ID to pick another.';
        } else {
            const id = first();
            const matches = editors.filter(item => item.editorId === id && item.paired);
            if (matches.length > 1) fail('E_EDITOR_AMBIGUOUS', 'Duplicate editor identities; close the duplicate editor and select again');
            target = matches[0];
            if (!target) fail('E_NOT_FOUND', 'Connected editor ID not found; run gandi editors');
        }
        writeDeviceSelection({editorId: target.editorId, origin: target.origin, endpoint: target.endpoint});
        // Selecting is not authorization and not binding; a different project always requires explicit bind.
        output({selected: true, editorId: target.editorId, origin: target.origin, ...selection, next: 'gandi bind'});
    } else if (command === 'revoke') output(await deviceRequest('/device/revoke', 'POST'));
    else if (command === 'doctor') {
        // Degrades instead of throwing: authentication or hub failures are the very things doctor must explain.
        const diagnostics = homeDiagnostics();
        const info = await hubInfo();
        let service = null;
        try { service = await serviceStatus(); } catch { /* the hub.reachable field already says it is down */ }
        const report = {version: cliVersion, configDir: diagnostics.configDir, home: process.env.GANDI_CLI_HOME ?? null,
            profile: diagnostics.profile, ...(service ? {service} : {}), files: {credential: diagnostics.codePath, credentialExists: diagnostics.codeFileExists,
                binding: bindingPath(), bindingExists: fs.existsSync(bindingPath()),
                selection: deviceSelectionPath(), selectionExists: fs.existsSync(deviceSelectionPath())},
            selection: readDeviceSelection(),
            hub: {endpoint: deviceHubEndpoint(), reachable: Boolean(info),
                ...(info ? {version: info.version, stateDir: info.stateDir, sameHome: samePath(info.stateDir, configDir())} : {})}};
        if (info && !report.hub.sameHome) report.warning = WRONG_HOME_HINT;
        // service.version 是 hub 协议版本（固定 0.1.0）；hub 进程的包版本在 hub.version，和本 CLI 不一致说明还在跑旧进程
        if (info?.version && info.version !== cliVersion)
            report.versionWarning = `hub 进程是 ${info.version}，CLI 是 ${cliVersion}：hub 还在跑旧代码。运行 gandi stop 再 gandi start 重启（service.version 是协议版本，不代表包版本）`;
        const timeoutWarning = timeoutProblem();
        if (timeoutWarning) report.timeoutWarning = `${timeoutWarning} (GANDI_CLI_TIMEOUT_MS / --timeout is ignored here; editor commands would fail with E_ARGS until it is fixed)`;
        try {
            const legacyEnv = Boolean(process.env.GANDI_CLI_ENDPOINT || process.env.GANDI_CLI_HTTP_PORT || process.env.GANDI_CLI_WS_PORT);
            // An authenticated hub with no paired editor: say so without asking any editor bridge.
            if (service?.running && !legacyEnv && !(await deviceEditors()).some(editor => editor.paired)) {
                Object.assign(report, {bridge: true, paired: false, bound: false,
                    error: {code: 'E_NO_EDITOR', message: 'No paired editor is connected to the hub yet'},
                    next: `Open the editor (${onlineEditorsText}), click ${CONNECT_STEP} and authorize the exact website once; allow browser local-network access if prompted`});
            } else {
            const s = await status();
            const binding = bindingForEndpoint();
            const recent = s.lastTimeout && s.lastTimeout.ageMs < 10 * 60 * 1000 ? s.lastTimeout : null;
            Object.assign(report, {bridge: true, paired: s.paired, bound: !!binding?.session && s.session === binding.session,
                loading: s.loading === true, ...(recent ? {editorUnresponsive: true, lastTimeout: recent} : {}),
                next: recent ? '编辑器无响应（最近一次请求超时），请刷新编辑器标签页后重试' :
                    !s.paired ? 'Open a local editor; authorize this device once if needed' :
                        binding?.session !== s.session ? 'gandi bind' : 'gandi guide start'});
            }
        } catch (error) {
            const diagnosed = await diagnoseConnection(error);
            Object.assign(report, {bridge: false, paired: false, bound: false,
                error: {code: diagnosed.code ?? 'E_INTERNAL', message: diagnosed.message ?? String(diagnosed), details: diagnosed.details},
                next: diagnosed.details?.hint ?? 'Fix the error above, then run gandi doctor again'});
        }
        output(report);
    } else if (command === 'bind') {
        const bound = await bindEditor();
        output({bound: true, next: 'gandi guide index (pick the guide for your task before writing); gandi files --kind blocks', ...(bound.retried ? {retried: true, retry: bound.retried, warning: 'The first attempt hit ' + bound.retried.reason +
            '; bound after one retry. If the editor switched projects, check overview.'} : {}), overview: bound.overview});
    } else if (command === 'restart') {
        await stopService();
        output({...await startService(), restarted: true, note: 'Editor tabs reconnect by themselves within a few seconds; then gandi up'});
    } else if (command === 'up') output(await up());
    // pull reads with list_files / read_file; push writes through 'write_files' (lib/sync.mjs)
    else if (command === 'pull' || command === 'push') {
        const dir = first();
        const s = await status().catch(() => null);
        const result = command === 'pull' ? await pull(request, dir, {force: flag('--force'), project: s?.project?.key ?? null,
            editor: readDeviceSelection()?.origin ?? null}) :
            await push(request, dir, {force: flag('--force'), dryRun: flag('--dry-run'), remove: flag('--delete'), project: s?.project?.key ?? null});
        output(result);
        if (result.pushed === false && !result.dryRun) process.exitCode = 2;
    } else if (command === 'guide') {
        const topic = positional[0] || 'start';
        const content = Object.hasOwn(guides, topic) ? guides[topic] : await request('get_guide', {topic});
        // --text: the guide as plain text (JSON escapes every newline, which hides tables and code)
        if (flag('--text')) console.log(typeof content === 'string' ? content : JSON.stringify(content, null, 2));
        else output({topic, content, ...(topic === 'start' ? {next: 'gandi guide index lists every guide by task'} : {})});
    } else if (command === 'tools') {
        const query = (positional[0] ?? '').toLowerCase();
        const matched = toolDescriptors.filter(tool => !query || `${tool.name} ${tool.description}`.toLowerCase().includes(query));
        // --compact: 名字 + 第一句 + 必填参数；完整说明用 gandi tools NAME
        output({editorTools: flag('--compact') ? matched.map(tool => ({name: tool.name,
            summary: tool.description.split(/(?<=[.。])\s/)[0].slice(0, 160), required: tool.inputSchema?.required ?? []})) : matched});
    }
    else if (command === 'overview') output(await request('get_overview'));
    else if (command === 'files' && (positional.length || option('--cursor') || option('--sort') || option('--json') || option('--args-file'))) {
        // gandi files GLOB: match paths with a glob, sorted and paged by cursor
        for (const key of ['--exclude', '--include-rig', '--offset']) if (flag(key))
            fail('E_ARGS', `${key} does not combine with a glob; filter with --kind / --prefix and page with --cursor`);
        const queryArgs = inputArgs();
        const put = (key, value) => {
            if (value === undefined) return;
            if (Object.hasOwn(queryArgs, key) && JSON.stringify(queryArgs[key]) !== JSON.stringify(value))
                fail('E_ARGS', `Conflicting JSON/flag value for ${key}`);
            queryArgs[key] = value;
        };
        for (const key of ['prefix', 'kind', 'cursor', 'sort']) put(key, option(`--${key}`));
        if (option('--limit')) put('limit', Number(option('--limit')));
        put('glob', positional[0]);
        const found = await request('find_files', queryArgs);
        output(flag('--compact') && Array.isArray(found?.files) ?
            {...found, files: found.files.map(item => ({path: item.path, kind: item.kind, rev: item.rev}))} : found);
    }
    else if (command === 'files') {
        const listed = await request('list_files', {prefix: option('--prefix') ?? '',
            ...(option('--kind') ? {kind: option('--kind')} : {}), ...(option('--exclude') ? {exclude: option('--exclude')} : {}),
            ...(flag('--include-rig') ? {includeRig: true} : {})});
        // stdout keeps the array older scripts parse; the hidden-rig count goes to stderr so it is not silent
        let entries = fileList(listed);
        // ref: the shortest spelling the editor accepts for this path (the ~id parts left out where unambiguous), for shells
        if (Array.isArray(entries)) {
            const short = shortPaths(entries.map(item => item.path));
            entries = entries.map(item => ({...item, ref: '/' + short.get(item.path)}));
        }
        if (Array.isArray(entries) && (flag('--compact') || option('--limit') || option('--offset'))) {
            const number = (key, fallback) => { const raw = option(key); if (raw === undefined) return fallback;
                if (!/^\d+$/.test(raw)) fail('E_ARGS', `${key} must be a non-negative integer`); return Number(raw); };
            const offset = number('--offset', 0), limit = number('--limit', entries.length);
            const total = entries.length;
            entries = entries.slice(offset, offset + limit);
            if (flag('--compact')) entries = entries.map(item => ({ref: item.ref, path: item.path, kind: item.kind, rev: item.rev}));
            if (offset + limit < total) console.error(`gandi: showing ${entries.length} of ${total} files; next --offset ${offset + limit}`);
        } else if (Array.isArray(entries) && entries.length > 300 && !option('--kind'))
            console.error(`gandi: ${entries.length} files listed; narrow with --kind / --prefix, or use --compact --limit N`);
        output(entries);
        if (!Array.isArray(listed) && listed?.hidden)
            console.error(`gandi: ${listed.hidden.rig ?? 0} rig file(s) hidden; add --include-rig to list them`);
    }
    else if (command === 'outline') output(await request('project_outline', inputArgs()));
    else if (command === 'scenes') {
        // gandi scenes                       -> list_scenes (every scene, state, sprites, cross-scene sprites)
        // gandi scenes ACTION [--scene S --name N ...] -> scene_edit (create|rename|duplicate|delete|reorder|set-entry|edit|
        //                                       move-sprite|copy-sprite|set-sprite-scenes|set-variable-scope); extra fields via --json
        const sub = positional[0];
        if (sub === undefined || sub === 'list') output(await request('list_scenes', {}));
        else {
            const actionNames = {create: 'create', rename: 'rename', duplicate: 'duplicate', delete: 'delete', reorder: 'reorder',
                'set-entry': 'set_entry', edit: 'edit', 'move-sprite': 'move_sprite', 'copy-sprite': 'copy_sprite',
                'set-sprite-scenes': 'set_sprite_scenes', 'set-variable-scope': 'set_variable_scope'};
            if (!Object.hasOwn(actionNames, sub)) fail('E_ARGS', `Unknown scenes action ${sub}; use list, ${Object.keys(actionNames).join(', ')}`);
            const editArgs = inputArgs();
            const put = (key, value) => {
                if (Object.hasOwn(editArgs, key) && JSON.stringify(editArgs[key]) !== JSON.stringify(value))
                    fail('E_ARGS', `Conflicting JSON/flag value for ${key}`);
                editArgs[key] = value;
            };
            put('action', actionNames[sub]);
            for (const [flagName, key] of [['--scene', 'scene'], ['--name', 'name'], ['--copy-from', 'copyFrom'], ['--sprite', 'sprite'],
                ['--variable', 'variable'], ['--scope', 'scope']]) if (option(flagName)) put(key, option(flagName));
            if (option('--index')) {
                if (!/^\d+$/.test(option('--index'))) fail('E_ARGS', '--index must be a whole number from 0');
                put('index', Number(option('--index')));
            }
            // --scenes '*' | none | A,B  (set-sprite-scenes)
            if (option('--scenes')) put('scenes', option('--scenes') === '*' ? '*' : option('--scenes') === 'none' ? null :
                option('--scenes').split(',').map(name => name.trim()).filter(Boolean));
            if (flag('--confirm')) put('confirm', true);
            output(await request('scene_edit', editArgs));
        }
    }
    else if (command === 'grep') {
        const queryArgs = inputArgs();
        const put = (key, value) => {
            if (value === undefined) return;
            if (Object.hasOwn(queryArgs, key) && JSON.stringify(queryArgs[key]) !== JSON.stringify(value))
                fail('E_ARGS', `Conflicting JSON/flag value for ${key}`);
            queryArgs[key] = value;
        };
        for (const key of ['prefix', 'kind', 'cursor', 'sort']) put(key, option(`--${key}`));
        if (option('--limit')) put('limit', Number(option('--limit')));
        {
            if (flag('--files') && flag('--count')) fail('E_ARGS', '--files and --count conflict');
            // --opcode: an opcode such as motion_movesteps is printed as motion.movesteps on a page; which _ is the dot is
            // not knowable for extension ids, so every _ matches either character
            if (flag('--opcode')) {
                if (flag('--regex')) fail('E_ARGS', '--opcode and --regex conflict');
                put('syntax', 'opcode');
            }
            put('query', positional[0]);
            put('glob', option('--glob'));
            if (option('--context')) put('context', Number(option('--context')));
            if (flag('--regex')) put('syntax', 'regex');
            if (flag('--case-sensitive')) put('caseSensitive', true);
            if (flag('--files')) put('mode', 'files');
            if (flag('--count')) put('mode', 'count');
        }
        output(await request('search_files', queryArgs));
    }
    else if (command === 'read') {
        const file = await request('read_file', {ref: first(),
            offset: option('--offset') ? Number(option('--offset')) : undefined,
            limit: option('--limit') ? Number(option('--limit')) : undefined,
            full: flag('--full') || option('--output') ? true : undefined});
        if (!option('--output')) output(file);
        else {
            // --output FILE: the content goes to a local file as it is (no JSON escaping), the metadata to stdout;
            // edit the file, then gandi write REF --file FILE --base-rev REV with the rev printed here.
            if (option('--offset') || option('--limit')) fail('E_ARGS', '--output saves the whole file; drop --offset / --limit');
            if (typeof file?.content !== 'string') fail('E_INPUT', 'This file has no content to save');
            fs.writeFileSync(option('--output'), file.encoding === 'base64' ? Buffer.from(file.content, 'base64') : file.content);
            const {content: _content, ...metadata} = file;
            output({...metadata, saved: option('--output'),
                next: 'gandi write ' + JSON.stringify(file.path) + ' --file ' + JSON.stringify(option('--output')) + ' --base-rev ' + file.rev});
        }
    }
    else if (command === 'search') output(await request('search', {query: first(), prefix: option('--prefix'),
        mode: option('--mode'), limit: option('--limit') ? Number(option('--limit')) : undefined}));
    else if (command === 'blocks') {
        const found = await request('get_blocks_help', {query: positional.join(' '),
            limit: option('--limit') ? Number(option('--limit')) : undefined,
            offset: option('--offset') ? Number(option('--offset')) : undefined,
            paged: flag('--paged') || option('--offset') !== undefined ? true : undefined});
        // --dsl: one line per block, the way it is written on a page, with its block text as a comment
        if (flag('--dsl')) {
            const items = Array.isArray(found) ? found : Array.isArray(found?.items) ? found.items : [];
            console.log(items.map(item => `${item.example ?? item.opcode}${item.text ? `    // ${item.text.en ?? item.text.zh ?? Object.values(item.text)[0]}` : ''}`)
                .join('\n') || '(no block matches; try a single word or an opcode)');
        } else output(found);
    }
    else if (command === 'extensions') output(await request('list_extensions', {query: positional.join(' '),
        limit: option('--limit') !== undefined ? Number(option('--limit')) : undefined,
        offset: option('--offset') !== undefined ? Number(option('--offset')) : undefined,
        paged: flag('--paged') || option('--offset') !== undefined ? true : undefined,
        source: option('--source'), tag: option('--tag'),
        loaded: flag('--loaded') ? true : flag('--unloaded') ? false : undefined,
        searchIn: option('--search-in'), includeHidden: flag('--include-hidden') ? true : undefined}));
    else if (command === 'extension') output(await request('lookup_extension', {extensionId: first()}));
    else if (command === 'extension-blocks') output(await request('get_extension_blocks', {extensionId: first(),
        query: positional.slice(1).join(' '),
        limit: option('--limit') !== undefined ? Number(option('--limit')) : undefined,
        offset: option('--offset') !== undefined ? Number(option('--offset')) : undefined,
        source: option('--source')}));
    else if (command === 'extension-sources') output(await request('list_extension_sources'));
    else if (command === 'check') {
        const hasContent = option('--file') || flag('--stdin');
        if (flag('--baseline') && !hasContent) fail('E_ARGS', '--baseline compares new content (--file / --stdin) with the page as stored');
        let checked = await request('check', {ref: first(), ...(hasContent ? {content: await fileContent()} : {})});
        if (flag('--baseline')) {
            // 只留下新内容比库里原样多出来的诊断（行号会漂移，按 code+message 计数比较）
            const stored = await request('check', {ref: first()});
            const key = item => `${item.code ?? ''}|${item.severity ?? ''}|${item.message ?? ''}`;
            const known = new Map();
            for (const item of stored?.diagnostics ?? []) known.set(key(item), (known.get(key(item)) ?? 0) + 1);
            const added = (checked?.diagnostics ?? []).filter(item => {
                const left = known.get(key(item)) ?? 0;
                if (left > 0) { known.set(key(item), left - 1); return false; }
                return true;
            });
            checked = {...checked, baseline: {storedValid: stored?.valid, storedDiagnostics: stored?.diagnostics?.length ?? 0,
                note: 'diagnostics lists only what the new content adds over the stored page'},
                diagnostics: added, valid: checked?.valid === false ? added.length === 0 : checked?.valid};
        }
        output(checked);
        if (checked?.valid !== false) reportCheckWarnings(checked);
    }
    else if (command === 'write' || command === 'mkdir') {
        const ref = first();
        if (command === 'mkdir' && !ref.endsWith('/')) fail('E_ARGS', 'Folder path must end in /');
        const baseRev = command === 'mkdir' ? null : option('--base-rev');
        if (baseRev === undefined) fail('E_BASE_REV', 'Pass --base-rev REV to update or --base-rev null to create');
        const written = await request('write_file', {ref, content: command === 'mkdir' ? '' : await fileContent(),
            baseRev: baseRev === 'null' ? null : baseRev});
        output(written); reportWarnings(written);
    } else if (command === 'edit') {
        const editsFile = option('--edits-file');
        const editInput = editsFile ? parseObject(readUtf8(editsFile)) : inputArgs();
        const allowedKeys = editsFile ? ['edits'] : ['edits', 'baseRev'];
        for (const key of Object.keys(editInput)) if (!allowedKeys.includes(key))
            fail('E_ARGS', `Unknown edit input argument ${key}; REF must be positional`);
        if (flag('--base-rev') && Object.hasOwn(editInput, 'baseRev'))
            fail('E_ARGS', 'Duplicate baseRev in JSON and --base-rev');
        const baseRev = option('--base-rev') ?? editInput.baseRev;
        if (baseRev === undefined) fail('E_BASE_REV', 'Pass --base-rev REV or baseRev in --json/--args-file');
        const edited = await request(flag('--dry-run') ? 'preview_edit' : 'edit_file', {ref: first(), baseRev, edits: editInput.edits});
        output(edited); reportWarnings(edited);
    } else if (command === 'arrange') {
        output(await request('arrange', {ref: positional[0], ...(flag('--lost-only') ? {mode: 'lost'} : {}),
            ...(flag('--dry-run') ? {dryRun: true} : {}), ...(flag('--undo') ? {undo: true} : {})}));
    } else if (command === 'tests') output(fileList(await request('list_files', {kind: 'test'})));
    else if (command === 'test-check') output(await request('validate_test_suite', {content: await fileContent()}));
    else if (command === 'test') {
        if (!flag('--expected-rev')) fail('E_BASE_REV', 'Pass --expected-rev REV from the saved suite read');
        output(await request('run_test_suite', {ref: first(), expectedRev: option('--expected-rev'),
            ...(flag('--case') ? {caseNames: [option('--case')]} : {})}));
    } else if (command === 'rm') {
        // gandi rm REF... [--confirm]: delete files, pages, folders or whole sprites (a sprite directory ending in / deletes
        // its sprite.json, i.e. the sprite with its costumes, sounds and pages). Without --confirm nothing is deleted.
        // Resolved from the file listing only: read_file would install a page's missing extensions as a side effect.
        const listing = async prefix => { const listed = fileList(await request('list_files', {prefix, includeRig: true}));
            return Array.isArray(listed) ? listed : []; };
        let everything = null;
        const targets = [];
        for (const ref of positional) {
            if (!ref.startsWith('/')) { // a file id
                everything ??= await listing('');
                const hit = everything.find(item => item.id === ref);
                if (!hit) fail('E_NOT_FOUND', `No file with id ${ref}; pass a path from gandi files`, undefined, {ref});
                targets.push({file: hit, inside: []});
                continue;
            }
            // The listing is canonical (name~id); REF may leave the ~id out, so compare segment by segment.
            const under = await listing(ref);
            const exact = under.find(item => sameRef(ref, item.path));
            const sprite = ref.endsWith('/') ? under.find(item => item.kind === 'sprite' && sameRef(`${ref}sprite.json`, item.path)) : null;
            if (sprite) targets.push({file: sprite, inside: under.filter(item => item !== sprite)});
            else if (exact) targets.push({file: exact, inside: ref.endsWith('/') ? under.filter(item => item !== exact) : []});
            else fail('E_NOT_FOUND', ref.endsWith('/') ?
                `${ref} is not a sprite directory or a page folder (costume and sound directories cannot be deleted as a whole: delete the files in them)` :
                `No file at ${ref}; copy the path from gandi files`, undefined, {ref, ...(under.length ? {under: under.slice(0, 20).map(item => item.path)} : {})});
        }
        const paths = [...new Set(targets.map(item => item.file.path))];
        const patch = `*** Begin Patch\n${paths.map(item => `*** Delete File: ${item}`).join('\n')}\n*** End Patch\n`;
        const baseRevs = Object.fromEntries(targets.filter(item => item.file.rev).map(item => [item.file.path, item.file.rev]));
        const count = list => { const kinds = {}; for (const item of list) kinds[item.kind] = (kinds[item.kind] ?? 0) + 1; return kinds; };
        const plan = targets.map(item => ({path: item.file.path, kind: item.file.kind,
            ...(item.inside.length ? {alsoDeletes: count(item.inside)} : {})}));
        if (!flag('--confirm')) {
            const preview = await request('apply_patch', {patch, dryRun: true, baseRevs});
            rmPreview = true;
            output({...preview, deleted: false, wouldDelete: plan,
                note: 'Nothing was deleted. Run again with --confirm. A restore point is saved first: deleted things do NOT come back with ' +
                    'gandi turn undo, only with gandi history restore ID --confirm (which replaces the whole project).'});
        } else {
            // undo_turn cannot resurrect a deleted sprite, costume or page: the only way back is a whole-project restore point.
            let restorePoint = null;
            if (!flag('--no-restore-point')) {
                // begin_turn rather than save_restore_point: its restore point counts towards the automatic limit, so
                // repeated deletes do not pile up manual restore points that are never pruned.
                const turn = await request('begin_turn', {title: `gandi rm ${paths.length} item(s)`});
                restorePoint = turn?.restorePoint ?? null;
            }
            const removed = await request('apply_patch', {patch, baseRevs});
            output({...removed, deleted: plan, ...(restorePoint ? {restorePoint, undo: 'gandi history restore ID --confirm (replaces the whole project)'} : {})});
            reportWarnings(removed);
        }
    } else if (command === 'patch') {
        // --from-dir DIR: every file under DIR replaces the virtual file at the same relative path (new ones are added)
        const fromDir = async () => {
            const root = path.resolve(option('--from-dir'));
            if (!fs.statSync(root, {throwIfNoEntry: false})?.isDirectory()) fail('E_INPUT', `--from-dir is not a directory: ${root}`);
            const files = [];
            const walk = dir => { for (const entry of fs.readdirSync(dir, {withFileTypes: true}))
                entry.isDirectory() ? walk(path.join(dir, entry.name)) : files.push(path.join(dir, entry.name)); };
            walk(root);
            if (!files.length) fail('E_INPUT', '--from-dir contains no files');
            const parts = ['*** Begin Patch'];
            for (const file of files.sort()) {
                const ref = '/' + path.relative(root, file).split(path.sep).join('/');
                const lines = readUtf8(file).replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
                const clash = lines.find(line => line.startsWith('@@') || /^\*\*\* /.test(line));
                if (clash !== undefined) fail('E_INPUT', `${ref}: a line starting with @@ or *** cannot be carried by a patch; use gandi write instead`);
                // existence from the listing: read_file would install a page's missing extensions as a side effect
                const found = fileList(await request('list_files', {prefix: ref, includeRig: true}));
                const hit = Array.isArray(found) ? found.find(item => sameRef(ref, item.path)) : null;
                const exists = Boolean(hit);
                parts.push(`*** ${exists ? 'Update' : 'Add'} File: ${hit?.path ?? ref}`, ...lines);
            }
            parts.push('*** End Patch');
            return parts.join('\n') + '\n';
        };
        const patched = await request('apply_patch', {patch: option('--from-dir') ? await fromDir() : await fileContent(), dryRun: flag('--dry-run'),
            ...(option('--revs') ? {baseRevs: parseObject(readUtf8(option('--revs')))} : {})});
        output(patched); reportWarnings(patched);
    } else if (command === 'run') {
        const runArgs = inputArgs();
        const put = (key, value) => {
            if (Object.hasOwn(runArgs, key) && JSON.stringify(runArgs[key]) !== JSON.stringify(value))
                fail('E_ARGS', `Conflicting JSON/flag value for ${key}`);
            runArgs[key] = value;
        };
        // the common arguments as flags, so a plain run needs no JSON (and no shell quoting)
        if (option('--frames')) {
            if (!/^[0-9]+$/.test(option('--frames'))) fail('E_ARGS', '--frames must be a whole number');
            put('frames', Number(option('--frames')));
        }
        if (flag('--stop-after')) put('stopAfter', true);
        if (flag('--no-green-flag')) put('greenFlag', false);
        if (option('--scene')) put('scene', option('--scene'));
        if (option('--background')) put('background', option('--background').split(',').map(name => name.trim()).filter(Boolean));
        if (flag('--scenes')) put('scenes', true);
        if (option('--runner')) put('runner', option('--runner'));
        if (flag('--confirm-host-stage')) put('confirmHostStage', true);
        output(await request('run', runArgs));
    } else if (command === 'scene') {
        // gandi scene ACTION [SCENE]: runner-only scene control (scene_runtime). unload-idle / restart may omit SCENE.
        const actionNames = {start: 'start', stop: 'stop', show: 'show', pause: 'pause', resume: 'resume', input: 'set_input',
            'set-input': 'set_input', switch: 'switch', restart: 'restart', load: 'load', unload: 'unload', 'unload-idle': 'unload_idle'};
        const action = Object.hasOwn(actionNames, positional[0]) ? actionNames[positional[0]] : null;
        if (!action) fail('E_ARGS', `Unknown scene action ${positional[0]}; use ${Object.keys(actionNames).join(', ')}`);
        const sceneArgs = inputArgs();
        const put = (key, value) => {
            if (Object.hasOwn(sceneArgs, key) && JSON.stringify(sceneArgs[key]) !== JSON.stringify(value))
                fail('E_ARGS', `Conflicting JSON/flag value for ${key}`);
            sceneArgs[key] = value;
        };
        put('action', action);
        if (positional[1] !== undefined) put('scene', positional[1]);
        if (flag('--background') && flag('--foreground')) fail('E_ARGS', '--background and --foreground conflict');
        if (flag('--background')) put('background', true);
        if (flag('--foreground')) put('background', false);
        if (option('--params')) put('params', parseObject(option('--params')));
        if (option('--enabled')) {
            if (!['true', 'false'].includes(option('--enabled'))) fail('E_ARGS', '--enabled must be true or false');
            put('enabled', option('--enabled') === 'true');
        }
        if (option('--runner')) put('runner', option('--runner'));
        if (flag('--confirm-host-stage')) put('confirmHostStage', true);
        output(await request('scene_runtime', sceneArgs));
    }
    else if (command === 'state') {
        const stateArgs = inputArgs();
        const put = (key, value) => {
            if (Object.hasOwn(stateArgs, key) && JSON.stringify(stateArgs[key]) !== JSON.stringify(value))
                fail('E_ARGS', `Conflicting JSON/flag value for ${key}`);
            stateArgs[key] = value;
        };
        if (option('--scene')) put('scene', option('--scene'));
        if (flag('--scenes')) put('scenes', true);
        // --sprite A[,B] reads those sprites with their local variables/lists; --locals alone does so for every sprite
        if (option('--sprite')) { put('sprites', option('--sprite').split(',').map(name => name.trim()).filter(Boolean)); put('locals', true); }
        if (flag('--locals')) put('locals', true);
        if (flag('--engine')) put('engine', true);
        output(await request('read_state', stateArgs));
    } else if (command === 'settings') {
        // gandi settings                       -> read project settings
        // gandi settings --set framerate=60 maxClones=unlimited turbo=false   -> change them (needs gandi bind)
        const pairs = [...(option('--set') ? [option('--set')] : []), ...positional].flatMap(item => item.split(',')).filter(Boolean);
        if (!flag('--set') && positional.length) fail('E_ARGS', 'Pass settings after --set, e.g. gandi settings --set framerate=60 turbo=false');
        if (flag('--dry-run') && !flag('--set')) fail('E_ARGS', '--dry-run needs --set key=value');
        if (!flag('--set')) output(await request('get_project_settings', {}));
        else {
            const changes = {};
            for (const pair of pairs) {
                const at = pair.indexOf('=');
                if (at <= 0) fail('E_ARGS', `Expected key=value, got ${JSON.stringify(pair)}`);
                const key = pair.slice(0, at); const raw = pair.slice(at + 1);
                if (Object.hasOwn(changes, key)) fail('E_ARGS', `Duplicate setting ${key}`);
                changes[key] = raw === 'true' ? true : raw === 'false' ? false : /^-?\d+$/.test(raw) ? Number(raw) : raw;
            }
            if (flag('--dry-run')) {
                // 只读当前值算出会变什么，不写项目
                const before = await request('get_project_settings', {});
                const current = before?.settings ?? before;
                const unknown = Object.keys(changes).filter(key => Array.isArray(before?.keys) && !before.keys.includes(key));
                if (unknown.length) fail('E_ARGS', `Unknown project setting: ${unknown.join(', ')}`, undefined, {keys: before.keys});
                output({dryRun: true, wouldChange: Object.fromEntries(Object.entries(changes)
                    .filter(([key, value]) => current?.[key] !== value).map(([key, value]) => [key, {from: current?.[key], to: value}])),
                    note: 'Nothing was written; values are not range-checked until applied'});
            } else {
                const result = await request('set_project_settings', changes);
                output(Array.isArray(result?.changed) && !result.changed.length ?
                    {...result, note: 'Nothing changed: every value was already set to what you asked for'} : result);
            }
        }
    }
    else if (command === 'view') {
        const viewArgs = inputArgs();
        // gandi view REF: a costume, a sound (its waveform), a block page; no REF is the running stage
        if (positional[0] !== undefined) {
            if (viewArgs.ref !== undefined && viewArgs.ref !== positional[0]) fail('E_ARGS', 'REF conflicts with JSON ref');
            viewArgs.ref = positional[0];
        }
        if (option('--scene')) {
            if (viewArgs.scene && viewArgs.scene !== option('--scene')) fail('E_ARGS', '--scene conflicts with JSON scene');
            viewArgs.scene = option('--scene');
        }
        if (option('--output')) {
            const format = formatForOutput(option('--output'));
            if (viewArgs.format && viewArgs.format !== format) fail('E_IMAGE_FORMAT', 'Explicit format conflicts with output extension');
            viewArgs.format = format;
        }
        // --text: the picture as a character grid plus a colour legend, for agents that cannot open an image
        if (flag('--text')) {
            if (viewArgs.format && viewArgs.format !== 'png') fail('E_IMAGE_FORMAT', '--text reads the PNG capture; use a .png output or none');
            if (option('--cols') && !/^[0-9]+$/.test(option('--cols'))) fail('E_ARGS', '--cols must be a whole number (20..160)');
            viewArgs.format = 'png';
        } else if (option('--cols')) fail('E_ARGS', '--cols needs --text');
        const result = await request('view', viewArgs);
        if (flag('--text')) {
            const image = decodeImageOutput(result, option('--output') ?? 'capture.png');
            if (option('--output')) fs.writeFileSync(option('--output'), image.bytes);
            const picture = pngToText(image.bytes, {cols: option('--cols') ? Number(option('--cols')) : undefined});
            console.log(describePicture(picture));
            if (result.describes?.excluded?.length) console.log(`Not in the capture: ${result.describes.excluded.join('; ')}`);
            if (option('--output')) console.log(`Image saved to ${option('--output')}`);
        } else if (option('--output')) {
            const image = decodeImageOutput(result, option('--output'));
            fs.writeFileSync(option('--output'), image.bytes);
            output({path: option('--output'), mime: image.mime, encoding: image.encoding,
                width: result.width, height: result.height, describes: result.describes});
        } else output(result);
    }
    else if (command === 'operations') output(await request('operation_status', {operationId: positional[0]}));
    else if (command === 'cancel') output(await request('cancel_operation', {operationId: first()}));
    else if (command === 'export') {
        const destination = option('--output');
        if (!destination || !/\.sb3$/i.test(destination)) fail('E_ARGS', 'export requires --output LOCAL.sb3');
        const exportOnce = () => request('export_project', {format: 'sb3',
            maxBytes: option('--max-bytes') ? Number(option('--max-bytes')) : undefined});
        let result;
        // the project changed while it was being packed (an edit, a reload): nothing was written, pack it once more
        try { result = await exportOnce(); }
        catch (error) { if (error?.code !== 'E_STALE_EXPORT') throw error; await sleep(1000); result = await exportOnce(); }
        if (fs.existsSync(destination) && !flag('--force'))
            fail('EEXIST', `${destination} exists; pass --force to replace it`, {fix: 'gandi export --output FILE --force'});
        if (fs.existsSync(destination)) {
            // never a half-written file at the destination: publish next to it, then replace in one rename
            const staging = `${destination}.${process.pid}.new.sb3`;
            const written = writeProjectOutput(result, staging);
            fs.renameSync(staging, destination);
            output({...written, path: path.resolve(destination), replaced: true});
        } else output(writeProjectOutput(result, destination));
    }
    else if (command === 'logs') {
        const logArgs = inputArgs();
        if (option('--runner') && logArgs.runner && option('--runner') !== logArgs.runner)
            fail('E_ARGS', '--runner conflicts with JSON runner');
        output(await request('read_logs', {...logArgs, ...(option('--runner') ? {runner: option('--runner')} : {})}));
    }
    else if (command === 'assert') {
        // gandi assert "score >= 3" "Hero.x > 0": expressions as arguments; --json {checks:[...]} still works
        const assertArgs = inputArgs();
        if (positional.length) {
            if (assertArgs.checks) fail('E_ARGS', 'Pass the checks either as arguments or in --json, not both');
            assertArgs.checks = positional;
        }
        if (option('--runner')) assertArgs.runner = option('--runner');
        if (!assertArgs.checks) fail('E_ARGS', 'Usage: gandi assert "score >= 3" "Hero.x > 0"   (gandi guide assertions)');
        output(await request('assert', assertArgs));
    }
    else if (command === 'install') output(await request('add_extension', {extensionId: first()}));
    else if (command === 'changes') output(await request('changes_since', {}));
    else if (command === 'runner') {
        const tool = {status: 'runner_status', reload: 'runner_reload', close: 'runner_close'}[first()];
        if (!tool) fail('E_ARGS', 'Usage: gandi runner status | reload | close');
        output(await request(tool, {}));
    }
    else if (command === 'script') {
        if (!option('--expected-rev')) fail('E_BASE_REV', 'Pass --expected-rev REV from reading the script file');
        const input = inputArgs();
        output(await request('run_sandbox_js', {path: first(), expectedRev: option('--expected-rev'),
            ...(Object.keys(input).length ? {input} : {}), ...(flag('--dry-run') ? {dryRun: true} : {})}));
    }
    else if (command === 'history') {
        // 编辑器「版本历史」的本机那一半；gandi restore 是老写法，下面那一支照旧
        const action = positional[0];
        const compact = v => ({id: v.id, at: new Date(v.at).toISOString(), kind: v.kind, ...(v.label ? {name: v.label} : {}),
            summary: v.summary || v.label || '', ...(v.starred ? {starred: true} : {}), ...(v.cloudId ? {inCloud: true} : {})});
        if (action === 'list' && positional.length === 1) {
            const all = await request('list_restore_points', {});
            const limit = Number(option('--limit') ?? 50);
            output({total: all.length, versions: all.slice(0, Number.isFinite(limit) && limit > 0 ? limit : 50).map(compact),
                hint: 'gandi history show ID for per-sprite changes; gandi history restore ID --confirm to go back'});
        } else if (action === 'show' && positional.length === 2) {
            const found = (await request('list_restore_points', {})).find(v => v.id === positional[1]);
            if (!found) fail('E_NOT_FOUND', `No version ${positional[1]} in this project (gandi history list)`);
            else output({...compact(found), changes: found.changes ?? [], size: found.size});
        } else if (action === 'save' && positional.length <= 2) output(await request('save_restore_point', {label: positional[1] ?? ''}));
        else if ((action === 'restore' || action === 'apply') && positional.length === 2) {
            if (!flag('--confirm')) output({restored: false, id: positional[1],
                note: 'Nothing changed. This replaces the WHOLE project with that version (the current state is saved as a ' +
                    '"before restore" version first, so it can be undone). Run again with --confirm.'});
            else output(await request('restore', {id: positional[1]}));
        } else if (action === 'delete' && positional.length >= 2) {
            const ids = positional.slice(1);
            if (!flag('--confirm')) output({deleted: [], ids, note: 'Nothing deleted. Deleted versions cannot be brought back. Run again with --confirm.'});
            else output(await request('delete_restore_points', {ids}));
        } else fail('E_ARGS', 'Usage: gandi history list [--limit N] | show ID | save [NAME] | restore ID --confirm | delete ID... --confirm');
    }
    else if (command === 'restore') {
        const action = positional[0];
        if (action === 'list' && positional.length === 1) output(await request('list_restore_points', {}));
        else if (action === 'save' && positional.length <= 2) output(await request('save_restore_point', {label: positional[1] ?? ''}));
        else if (action === 'apply' && positional.length === 2) {
            if (!flag('--confirm')) output({restored: false, id: positional[1],
                note: 'Nothing changed. restore replaces the WHOLE project with that restore point (everything done since is lost; ' +
                    'the current state is saved as a "before restore" point first). Run again with --confirm.'});
            else output(await request('restore', {id: positional[1]}));
        } else fail('E_ARGS', 'Usage: gandi restore list | save [LABEL] | apply ID --confirm');
    }
    else if (command === 'turn') {
        const action = positional[0];
        if (action === 'list' && positional.length === 1) output(await request('list_turns', {}));
        else if (action === 'begin' && positional.length <= 2) output(await request('begin_turn', {title: positional[1] ?? ''}));
        // only the latest turn can be undone, so the id is optional
        else if (action === 'undo' && positional.length <= 2) output(await request('undo_turn', {turnId: positional[1]}));
        else fail('E_ARGS', 'Usage: gandi turn begin [TITLE] | undo [TURN_ID] | list');
    }
    else if (command === 'call') {
        const method = first();
        callMethod = method;
        callArgs = inputArgs();
        output(await request(method, callArgs));
    } else fail('E_COMMAND', `Unknown command: ${command}. Run gandi --help`);
} catch (raised) {
    const error = await diagnoseConnection(raised);
    // --json-errors: 错误也写到 stdout（PowerShell 会把 stderr 包成 NativeCommandError）
    const report = args.includes('--json-errors') ? console.log : console.error;
    const guideTopic = error.details?.guideTopic ?? guideForError(error.code);
    report(JSON.stringify({ok: false, error: {code: error.code ?? 'E_INTERNAL', message: error.message ?? String(error),
        path: error.path, details: error.details, ...(guideTopic ? {hint: `gandi guide ${guideTopic}`} : {})}}));
    process.exitCode = 1;
}
