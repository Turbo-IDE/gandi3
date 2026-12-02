/**
 * gandi pull / gandi push: the project as a local folder.
 *
 * pull writes every editable virtual file to DIR with short paths (`主场景/Hero/main.js`, no `~id` unless two siblings
 * share a name) and records, per file, the id, the revision and the sha256 of the content it pulled in DIR/.gandi/sync.json.
 * push sends back what changed locally in as few batches as possible (write_files: staged and checked together,
 * committed in dependency order), and creates what is new: a new sprite is a directory with a sprite.json and its
 * costumes (created together, so it never starts with the placeholder costume), costumes and sounds are png / svg /
 * .pixels.txt / wav / mp3 / .score.json files, pages are .js files.
 *
 * Concurrency stays compare-and-swap: a file is written at the revision pull or the last push recorded. A revision can
 * move without the file changing (block pages also hash shared variables and procedures); then push reads the file and
 * compares its content with the recorded sha256 instead of reporting a conflict. Only a real edit made elsewhere is a
 * conflict, and --force is the explicit way to overwrite it.
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const MANIFEST_DIR = '.gandi';
const MANIFEST = 'sync.json';
const BINARY = /\.(png|jpe?g|gif|webp|bmp|wav|mp3|ogg|m4a|flac|ttf|otf|woff2?|zip|sb3)$/i;
/** Kinds that are views or summaries, not content: never pulled. */
const SKIP_KINDS = new Set(['overview', 'guide', 'library', 'folder']);
/** Per batch: the bridge accepts 12 MiB frames, base64 costs a third more. */
const BATCH_BYTES = 6 * 1024 * 1024;
const BATCH_FILES = 400;

export const isBinaryPath = file => BINARY.test(file);
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const bytesOf = file => file.encoding === 'base64' ? Buffer.from(file.content ?? '', 'base64') : Buffer.from(file.content ?? '', 'utf8');
const fail = (code, message, details) => { throw Object.assign(new Error(message), {code, ...(details ? {details} : {})}); };

/* ---- virtual path <-> local path ---- */

// Characters Windows does not allow in a file name. Virtual segments may contain them inside the ~id part.
const UNSAFE = /[<>:"|?*\\\u0000-\u001f]/g;
const escapeSegment = segment => segment.replace(UNSAFE, char => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
    .replace(/[. ]$/, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
const UNSAFE_ESCAPES = /%(3C|3E|3A|22|7C|3F|2A|5C|0[0-9A-F]|1[0-9A-F]|2E|20)/g;
const unescapeSegment = segment => segment.replace(UNSAFE_ESCAPES, (_all, hex) => String.fromCharCode(parseInt(hex, 16)));
/**
 * `name~id.ext` -> `name.ext`. The id is the first 6 characters of a Scratch id, each escaped to at most 3, and may itself
 * contain `~` (`Goal~jW~GqT` is Goal with id `jW~GqT`): the same rule as the editor's VirtualFiles.canonicalPath.
 */
// the extension is one dot part, or a known two-part one: an id may contain dots (造型1~X.eY.svg is 造型1 with id X.eY)
const extensionOf = segment => /(\.pixels\.txt|\.score\.json|\.[A-Za-z0-9]+)?$/.exec(segment)[1] ?? '';
const stripId = segment => {
    const extension = extensionOf(segment), body = segment.slice(0, segment.length - extension.length);
    for (let at = body.indexOf('~'); at > 0; at = body.indexOf('~', at + 1)) {
        const middle = body.length - at - 1;
        if (middle >= 1 && middle <= 18) return body.slice(0, at) + extension;
    }
    return segment;
};
/**
 * Short local paths for canonical virtual paths: a segment drops its `~id` when no other entry in the same directory
 * would get the same short name (the editor accepts the short form for exactly these, VirtualFiles.canonicalPath).
 */
export const shortPaths = paths => {
    const result = new Map();
    const children = new Map();
    for (const full of paths) {
        const parts = full.split('/').slice(1);
        for (let depth = 0; depth < parts.length; depth++) {
            const parent = parts.slice(0, depth).join('/');
            if (!children.has(parent)) children.set(parent, new Set());
            children.get(parent).add(parts[depth]);
        }
    }
    const shortName = (parent, segment) => {
        const short = stripId(segment);
        if (short === segment) return segment;
        const clash = [...children.get(parent) ?? []].some(other => other !== segment && (other === short || stripId(other) === short));
        return clash ? segment : short;
    };
    for (const full of paths) {
        const parts = full.split('/').slice(1);
        result.set(full, parts.map((part, depth) => shortName(parts.slice(0, depth).join('/'), part)).join('/'));
    }
    return result;
};
const localOf = shortPath => shortPath.split('/').map(escapeSegment).join('/');
export const refOfLocal = relative => '/' + relative.split(/[\\/]/).map(unescapeSegment).join('/');
/** Same rule as VirtualFiles.canonicalPath: a written segment matches `name~id[.ext]` with an id of 1-18 characters. */
const sameSegment = (written, canonical) => {
    if (written === canonical) return true;
    for (let dot = written.length; dot >= 0; dot = written.lastIndexOf('.', dot - 1)) {
        const name = written.slice(0, dot), extension = written.slice(dot);
        if (name && canonical.startsWith(`${name}~`) && canonical.endsWith(extension)) {
            const middle = canonical.length - name.length - 1 - extension.length;
            if (middle >= 1 && middle <= 18) return true;
        }
        if (dot === 0) break;
    }
    return false;
};
const sameRef = (written, canonical) => {
    const a = written.split('/'), b = canonical.split('/');
    return a.length === b.length && a.every((part, index) => sameSegment(part, b[index]));
};

/* ---- what a JSON file means, as opposed to how it is spelled ---- */

const SPRITE_KEYS = ['name', 'x', 'y', 'size', 'direction', 'visible', 'draggable', 'rotationStyle'];
const stable = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ?
    Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
/**
 * The editable meaning of a JSON virtual file: sprite.json without its derived fields (id, costumeCount ...) and with a
 * "group//name" read as the group plus the name; rig sections without their {$fields} wrapper. null: compare bytes.
 */
const meaningOf = (kind, text, folder) => {
    if (kind !== 'sprite' && kind !== 'rig' && kind !== 'variables' && kind !== 'scene') return null;
    let value;
    try { value = JSON.parse(text); } catch { return null; }
    if (!value || typeof value !== 'object') return null;
    if (kind === 'sprite') {
        const out = {};
        for (const key of SPRITE_KEYS) if (value[key] !== undefined) out[key] = value[key];
        if (typeof out.name === 'string' && folder && !out.name.includes('//')) out.name = `${folder}//${out.name}`;
        return stable(out);
    }
    if (kind === 'scene') { const {id: _id, ...rest} = value; return stable(rest); }
    return stable(Object.hasOwn(value, '$fields') && Object.hasOwn(value, 'value') ? value.value : value);
};

/* ---- manifest ---- */

const manifestPath = dir => path.join(dir, MANIFEST_DIR, MANIFEST);
export const readManifest = dir => {
    try {
        const value = JSON.parse(fs.readFileSync(manifestPath(dir), 'utf8'));
        return value?.version === 1 && value.files && typeof value.files === 'object' ? value : null;
    } catch { return null; }
};
const writeManifest = (dir, manifest) => {
    fs.mkdirSync(path.join(dir, MANIFEST_DIR), {recursive: true});
    const temporary = `${manifestPath(dir)}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(manifest, null, 1));
    fs.renameSync(temporary, manifestPath(dir));
};
const walk = (dir, base = dir, out = []) => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        if (entry.name.startsWith('.') || entry.name === 'Thumbs.db' || entry.name === 'desktop.ini') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, base, out);
        else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
    }
    return out;
};

/* ---- remote listing ---- */

const listing = async request => {
    const listed = await request('list_files', {prefix: '', includeRig: true});
    return Array.isArray(listed) ? listed : Array.isArray(listed?.files) ? listed.files : [];
};
/** Views of one costume (svg/png/pixels) or sound (audio/score) share the last two parts of their id. */
const entityOf = file => {
    const match = /^(costume|pixels|sound|score):(.+)$/.exec(file.id);
    return match ? `${match[1] === 'sound' || match[1] === 'score' ? 'sound' : 'costume'}:${match[2]}` : null;
};
/**
 * The one file to pull per costume / sound: the text view when it is editable (pixel art, a score), the media
 * otherwise. A sound always has a score view; it holds a score only when the sound was made from one.
 */
const choose = async (files, request) => {
    const groups = new Map();
    const chosen = [];
    for (const file of files) {
        if (SKIP_KINDS.has(file.kind) || file.path.endsWith('/') || file.writable === false && file.kind !== 'pixels') continue;
        const entity = entityOf(file);
        if (!entity) { chosen.push(file); continue; }
        if (!groups.has(entity)) groups.set(entity, []);
        groups.get(entity).push(file);
    }
    for (const views of groups.values()) {
        const pixels = views.find(view => view.kind === 'pixels' && view.writable !== false);
        const score = views.find(view => view.kind === 'score');
        if (pixels) { chosen.push(pixels); continue; }
        if (score) {
            const read = await request('read_file', {ref: score.id, full: true});
            let hasScore = false;
            try { hasScore = JSON.parse(read.content)?.score != null; } catch { /* not a score */ }
            if (hasScore) { chosen.push({...score, content: read}); continue; }
        }
        const media = views.find(view => view.kind !== 'pixels' && view.kind !== 'score');
        if (media) chosen.push(media);
    }
    return chosen;
};

/* ---- pull ---- */

export const pull = async (request, dir, {force = false, project = null, editor = null} = {}) => {
    const root = path.resolve(dir);
    const previous = readManifest(root);
    if (!previous && fs.existsSync(root) && fs.readdirSync(root).filter(name => !name.startsWith('.')).length && !force)
        fail('E_SYNC_DIR', `${root} is not empty and was not made by gandi pull; pull into a new or empty directory, or pass --force`);
    const files = await choose(await listing(request), request);
    const local = shortPaths(files.map(file => file.path));
    const manifest = {version: 1, project, editor, pulledAt: new Date().toISOString(), files: {}};
    const written = [], kept = [], removed = [];
    const seen = new Set();
    for (const file of files) {
        const relative = localOf(local.get(file.path));
        seen.add(relative);
        const read = file.content ?? await request('read_file', {ref: file.id, full: true});
        const bytes = bytesOf(read);
        const remoteHash = sha256(bytes);
        const target = path.join(root, relative);
        const before = previous?.files[relative];
        if (fs.existsSync(target) && !force) {
            const localHash = sha256(fs.readFileSync(target));
            // changed here since the last sync, or written here and never synced (a push that stopped half-way): keep it,
            // push compares it with the editor's version
            if (before ? localHash !== before.local : localHash !== remoteHash) {
                kept.push(relative);
                // the editor still holds what this edit was based on, only its revision moved: base the edit on the new one
                if (before) manifest.files[relative] = remoteHash === before.sha256 ? {...before, rev: read.rev ?? file.rev} : before;
                continue;
            }
        }
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.writeFileSync(target, bytes);
        manifest.files[relative] = {id: file.id, path: read.path ?? file.path, kind: file.kind, rev: read.rev ?? file.rev,
            sha256: remoteHash, local: remoteHash};
        written.push(relative);
    }
    for (const [relative, entry] of Object.entries(previous?.files ?? {})) {
        if (seen.has(relative)) continue;
        const target = path.join(root, relative);
        if (fs.existsSync(target) && sha256(fs.readFileSync(target)) === entry.local) { fs.unlinkSync(target); removed.push(relative); }
        else if (fs.existsSync(target)) kept.push(relative);
    }
    writeManifest(root, manifest);
    return {dir: root, files: Object.keys(manifest.files).length, written: written.length,
        ...(kept.length ? {keptLocalChanges: kept} : {}), ...(removed.length ? {removed} : {}),
        layout: LAYOUT, next: `edit files under ${root}, then: gandi push ${JSON.stringify(dir)}`};
};

export const LAYOUT = {
    '<scene>/<sprite>/sprite.json': 'name, position, size, direction, visible, rotationStyle; a new directory with a sprite.json creates a sprite',
    '<scene>/<sprite>/*.js': 'block pages (DSL, gandi guide syntax); a new .js file adds a page',
    '<scene>/<sprite>/variables.json': 'this sprite\'s variables and lists (the stage\'s are global)',
    '<scene>/<sprite>/造型/': 'costumes: *.svg, *.png, *.pixels.txt (pixel art as text); order.json is their order',
    '<scene>/<sprite>/声音/': 'sounds: *.wav, *.mp3, or *.score.json (a score rendered to audio, gandi guide score)',
    '<scene>/<sprite>/装配/<object>/*.json': 'physics, collision, lights, particles, material (gandi guide physics|lighting|particles); @角色 is the sprite itself',
    '<scene>/<sprite>/装配/<object>/造型/<costume>/*.json': 'a layer for one costume only (the folder is the full costume name, URL-encoded)',
    '<scene>/<sprite>/瓦片地图.json': 'tile map drawn as character rows (gandi guide tilemap)',
    '<scene>/<stage>/场景设置/*.json': 'scene-wide lighting, physics world and particles',
    '代码/': 'code files (any extension; .glsl for shader blocks)'
};

/* ---- push ---- */

const phaseOf = (ref, creating) => {
    if (creating && ref.endsWith('/sprite.json')) return 0;
    if (/\/variables\.json$|\/scene\.json$/.test(ref)) return 1;
    if (/\/造型\/|\/声音\//.test(ref)) return ref.endsWith('/order.json') ? 3 : 2;
    if (ref.endsWith('.js') && !ref.startsWith('/代码/') && !ref.startsWith('/自动化/')) return 5;
    if (ref.endsWith('/sprite.json')) return 6;
    return 4;
};
const costumeFile = /\/造型\/([^/]+)\.(svg|png|pixels\.txt)$/;
/** Rig and scene sections exist in the editor only once their engine extension is installed. */
const SECTION_EXTENSION = [[/\/装配\/.*\/(物理|碰撞体)\.json$|\/场景设置\/物理世界\.json$/, 'gandiPhysics'],
    [/\/装配\/.*\/(光源|材质)\.json$|\/场景设置\/光照\.json$/, 'gandiLighting'],
    [/\/装配\/.*\/粒子\.json$|\/场景设置\/粒子\.json$/, 'gandiParticles']];
const extensionFor = ref => SECTION_EXTENSION.find(([pattern]) => pattern.test(ref))?.[1] ?? null;

/** A batch error from the editor, with virtual paths turned back into local ones. */
const problemsOf = (error, localOfRef) => {
    const list = [];
    const add = (item, fallbackPath) => {
        const file = localOfRef(item?.path ?? fallbackPath);
        if (Array.isArray(item?.diagnostics)) {
            for (const diagnostic of item.diagnostics) list.push({file, line: diagnostic.line, column: diagnostic.column,
                code: diagnostic.code, message: diagnostic.message, ...(diagnostic.fix ? {fix: diagnostic.fix} : {})});
        } else if (item?.message) list.push({file, line: item.line, column: item.column, code: item.code, message: item.message,
            ...(item.fix ? {fix: item.fix} : {})});
    };
    const details = error?.details;
    const items = Array.isArray(details) ? details : Array.isArray(details?.cause) ? details.cause : null;
    if (items) for (const item of items) add(item, error.path);
    if (!list.length) list.push({file: localOfRef(error?.path), code: error?.code, message: error?.message,
        ...(details?.fix ? {fix: details.fix} : {})});
    return list;
};

export const push = async (request, dir, {force = false, dryRun = false, remove = false, project = null} = {}) => {
    const root = path.resolve(dir);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) fail('E_SYNC_DIR', `${root} is not a directory; gandi pull DIR first`);
    const manifest = readManifest(root) ?? {version: 1, project, files: {}};
    // The folder remembers which project it was pulled from (its identity survives reloads and restore points)
    if (manifest.project && project && manifest.project !== project && !force)
        return {dir: root, pushed: false, error: {code: 'E_SYNC_PROJECT', message: 'This folder was pulled from a different project than the ' +
            'one open in the editor now. Pull this project into a new folder, or push --force to write this folder into it'}};
    // --force into another project: what this folder recorded about the old one says nothing about this one
    if (manifest.project && project && manifest.project !== project) manifest.files = {};
    if (project && !dryRun) manifest.project = project;
    const remote = await listing(request);
    const byId = new Map(remote.map(file => [file.id, file]));
    const findRemote = ref => remote.find(file => file.path === ref) ?? (() => {
        const hits = remote.filter(file => sameRef(ref, file.path));
        return hits.length === 1 ? hits[0] : null;
    })();
    const localFiles = walk(root).filter(relative => relative.includes('/')); // root-level files are not project files
    // local sprite folder -> the directory the editor made for it, when they differ (a "group//name" sprite lives in a
    // directory named after both): learnt from sprite.json entries, and from sprites this push creates
    const movedDirs = new Map();
    for (const [relative, entry] of Object.entries(manifest.files)) {
        if (!relative.endsWith('/sprite.json') || typeof entry.path !== 'string') continue;
        const from = refOfLocal(relative).slice(0, -'sprite.json'.length), to = entry.path.slice(0, -'sprite.json'.length);
        if (!sameRef(from.slice(0, -1), to.slice(0, -1))) movedDirs.set(from, to);
    }
    const mapRef = ref => { for (const [from, to] of movedDirs) if (ref.startsWith(from)) return to + ref.slice(from.length); return ref; };
    const changes = [];
    const conflicts = [], unchanged = [], notes = [];
    const pending = new Map(); // relative -> {localHash}
    const newSprites = new Map(); // sprite directory ref -> change
    for (const relative of localFiles) {
        const bytes = fs.readFileSync(path.join(root, relative));
        const localHash = sha256(bytes);
        const entry = manifest.files[relative];
        const ref = mapRef(refOfLocal(relative));
        const existing = (entry && byId.get(entry.id)) ?? findRemote(ref);
        if (entry && entry.local === localHash) { unchanged.push(relative); continue; }
        const binary = isBinaryPath(relative);
        const content = binary ? bytes.toString('base64') : bytes.toString('utf8');
        if (existing) {
            if (existing.writable === false) { notes.push(`${relative}: read-only in the editor, not pushed`); continue; }
            let baseRev = existing.rev, baseSha256 = entry?.sha256 ?? null, meaning = null;
            const structured = ['sprite', 'rig', 'variables', 'scene'].includes(existing.kind);
            if (!entry || entry.rev !== existing.rev || structured) {
                // the revision moved since this folder last saw the file: did its content change, or only what it depends on?
                const read = await request('read_file', {ref: existing.id, full: true});
                const remoteHash = sha256(bytesOf(read));
                const mine = binary ? null : meaningOf(existing.kind, content, read.folder);
                meaning = binary ? null : meaningOf(existing.kind, read.content, read.folder);
                if (remoteHash === localHash || (mine !== null && mine === meaning)) {
                    // same bytes, or the same meaning spelled differently (the editor adds $fields, ids, derived counts)
                    manifest.files[relative] = {id: existing.id, path: existing.path, kind: existing.kind, rev: read.rev, sha256: remoteHash, local: localHash};
                    unchanged.push(relative);
                    continue;
                }
                if (entry && remoteHash !== entry.sha256 && !force && entry.rev !== existing.rev) {
                    conflicts.push({file: relative, reason: 'changed in the editor since the last pull/push', fix: 'gandi pull to see it (your local edit is kept), or gandi push --force to overwrite'});
                    continue;
                }
                if (!entry) notes.push(`${relative}: replaces the editor's version (it was not pulled into this folder)`);
                baseRev = read.rev;
                baseSha256 = remoteHash;
            }
            let sent = content;
            // ids are the editor's, not something a folder can change (a folder pushed into another project carries old ids)
            if ((existing.kind === 'scene' || existing.kind === 'sprite') && meaning) {
                try {
                    const value = JSON.parse(content), remoteId = JSON.parse((await request('read_file', {ref: existing.id})).content).id;
                    if (value && typeof value === 'object' && 'id' in value && value.id !== remoteId) sent = JSON.stringify({...value, id: remoteId});
                } catch { /* sent as written */ }
            }
            if (existing.kind === 'sprite') {
                // "group//name" for a sprite that already has that group and name: send the bare name (the group is its folder)
                try {
                    const value = JSON.parse(sent), bare = typeof value.name === 'string' ? value.name.split('//').pop() : null;
                    if (bare && value.name.includes('//') && meaning && JSON.parse(meaning).name === value.name) sent = JSON.stringify({...value, name: bare});
                } catch { /* sent as written; the editor reports bad JSON */ }
            }
            changes.push({relative, phase: phaseOf(existing.path, false), meaning, change: {ref: existing.id, content: sent, baseRev,
                ...(baseSha256 ? {baseSha256} : {})}});
        } else {
            const change = {ref, content, baseRev: null};
            changes.push({relative, phase: phaseOf(ref, true), change});
            if (ref.endsWith('/sprite.json')) newSprites.set(ref.slice(0, -'sprite.json'.length), {relative, change});
        }
        pending.set(relative, localHash);
    }
    // A new sprite takes its costumes along: created in one step, without the placeholder costume.
    const inlined = new Set();
    for (const [spriteDir, {relative, change}] of newSprites) {
        let spec;
        try { spec = JSON.parse(change.content); } catch { fail('E_JSON', `${relative} is not valid JSON`); }
        const costumes = changes.filter(item => item.change.baseRev === null && item.change.ref.startsWith(`${spriteDir}造型/`) &&
            costumeFile.test(item.change.ref));
        const orderFile = localFiles.find(item => refOfLocal(item) === `${spriteDir}造型/order.json`);
        let order = [];
        if (orderFile) try { order = JSON.parse(fs.readFileSync(path.join(root, orderFile), 'utf8')).map(item => item.name ?? item); } catch { /* ignore */ }
        const nameOf = item => decodeURIComponent(costumeFile.exec(item.change.ref)[1]);
        costumes.sort((a, b) => ((order.indexOf(nameOf(a)) + 1 || 1e9) - (order.indexOf(nameOf(b)) + 1 || 1e9)) ||
            nameOf(a).localeCompare(nameOf(b)));
        if (costumes.length) {
            const {id: _id, costumeCount: _count, currentCostume: _current, ...rest} = spec ?? {};
            change.content = JSON.stringify({...rest, costumes: costumes.map(item => {
                const kind = costumeFile.exec(item.change.ref)[2];
                return {name: nameOf(item), [kind === 'pixels.txt' ? 'pixels' : kind]: item.change.content};
            })});
            for (const item of costumes) inlined.add(item);
        }
        if (orderFile) inlined.add(changes.find(item => item.relative === orderFile));
    }
    const ordered = changes.filter(item => !inlined.has(item)).sort((a, b) => a.phase - b.phase);
    if (remove) {
        for (const [relative, entry] of Object.entries(manifest.files)) {
            if (localFiles.includes(relative)) continue;
            const existing = byId.get(entry.id);
            if (existing) ordered.push({relative, phase: 9, change: {ref: existing.id, baseRev: existing.rev, delete: true}});
        }
    }
    const pathToLocal = new Map([...Object.entries(manifest.files).map(([relative, entry]) => [entry.path, relative]),
        ...ordered.map(item => [item.change.ref, item.relative])]);
    const localById = new Map(ordered.map(item => [item.change.ref, item.relative]));
    const idByPath = new Map(remote.map(file => [file.path, file.id]));
    const localOfRef = ref => pathToLocal.get(ref) ?? localById.get(ref) ?? localById.get(idByPath.get(ref)) ?? (typeof ref === 'string' ? [...pathToLocal.entries()]
        .find(([key]) => sameRef(key, ref) || sameRef(ref, key))?.[1] ?? ref : ref);
    const summary = {dir: root, created: [], updated: [], deleted: [], unchanged: unchanged.length,
        ...(conflicts.length ? {conflicts} : {}), ...(notes.length ? {notes} : {})};
    if (conflicts.length && !force) {
        return {...summary, pushed: false, error: {code: 'E_CONFLICT', message: `${conflicts.length} file(s) were changed in the editor; nothing was pushed`}};
    }
    if (!ordered.length) return {...summary, pushed: !dryRun, ...(dryRun ? {dryRun: true} : {}), note: 'nothing to push'};
    // batches: bounded bytes and count, never splitting a phase boundary for sprite creation (children need their sprite)
    const batches = [];
    let current = [], bytes = 0, phase = -1;
    for (const item of ordered) {
        const size = (item.change.content?.length ?? 0) + 200;
        // new sprites first on their own (their children need them); sprite.json updates last on their own: every page,
        // costume and variable written before changes the sprite's revision, which is re-read before that batch
        const boundary = (phase === 0 && item.phase !== 0) || (item.phase === 6 && phase !== 6);
        if (current.length && (bytes + size > BATCH_BYTES || current.length >= BATCH_FILES || boundary)) {
            batches.push(current); current = []; bytes = 0;
        }
        current.push(item); bytes += size; phase = item.phase;
    }
    if (current.length) batches.push(current);
    const warnings = [];
    let extensions = [];
    // A rig section that does not exist yet belongs to an extension that is not installed: install it, then the file exists
    const needed = [...new Set(ordered.filter(item => item.change.baseRev === null).map(item => extensionFor(item.change.ref)).filter(Boolean))];
    if (needed.length && !dryRun) {
        for (const id of needed) {
            try { await request('add_extension', {extensionId: id}); extensions.push(id); }
            catch (error) { notes.push(`could not install ${id} for its rig files: ${error?.message ?? error}`); }
        }
        const now = await listing(request);
        // installing makes the sections of that extension (and shared ones such as 场景设置/场景.json) exist
        for (const item of ordered) {
            if (item.change.baseRev !== null || item.change.ref.endsWith('/sprite.json')) continue;
            const hit = now.find(file => sameRef(item.change.ref, file.path));
            if (hit) { item.change = {ref: hit.id, content: item.change.content, baseRev: hit.rev}; item.created = true; }
        }
    }
    const createdSprites = [];
    for (const [index, batch] of batches.entries()) {
        for (const item of batch) {
            if (item.change.baseRev !== null) continue;
            for (const [from, to] of movedDirs) if (item.change.ref.startsWith(from)) { item.change.ref = to + item.change.ref.slice(from.length); break; }
        }
        /*
         * Earlier batches of this push change what later files' revisions depend on (new costumes change sprite.json's
         * costume count, a page that declares a variable moves every page). Re-read the updates of this batch: same meaning
         * or same content as planned -> current revision; --force -> current revision regardless.
         */
        if (index > 0 && !dryRun) {
            const now = await listing(request);
            for (const item of batch) {
                if (item.change.baseRev === null || item.change.delete) continue;
                const current = now.find(file => file.id === item.change.ref);
                if (!current || current.rev === item.change.baseRev) continue;
                if (force) { item.change.baseRev = current.rev; continue; }
                if (item.meaning == null) continue; // block pages: the editor rebases by baseSha256
                const read = await request('read_file', {ref: current.id, full: true});
                if (meaningOf(current.kind, read.content, read.folder) === item.meaning) item.change.baseRev = read.rev;
            }
        } else if (force && !dryRun) {
            const now = await listing(request);
            for (const item of batch) {
                const current = item.change.baseRev !== null && now.find(file => file.id === item.change.ref);
                if (current) item.change.baseRev = current.rev;
            }
        }
        // A sprite made by this push comes with files of its own (an empty main.js, variables.json): what this folder
        // has for them replaces those, at the revision they have now.
        if (index > 0 && !dryRun) {
            // whatever this push planned to create and that exists now was made by an earlier batch along with something
            // else (a sprite brings main.js and its rig sections): write it at its revision instead
            const now = await listing(request);
            for (const item of batch) {
                if (item.change.baseRev !== null) continue;
                const hit = now.find(file => sameRef(item.change.ref, file.path));
                if (hit) { item.change = {ref: hit.id, content: item.change.content, baseRev: hit.rev}; item.created = true; }
            }
            createdSprites.length = 0;
        }
        let result;
        try { result = await request('write_files', {changes: batch.map(item => item.change), ...(dryRun ? {dryRun: true} : {})}); }
        catch (error) {
            if (!dryRun) writeManifest(root, manifest); // what earlier batches wrote stays recorded
            return {...summary, pushed: false, ...(index ? {partial: `batches 1-${index} of ${batches.length} were written`} : {}),
                error: {code: error?.code ?? 'E_INTERNAL', message: error?.message ?? String(error)},
                problems: problemsOf(error, localOfRef)};
        }
        extensions.push(...result?.extensions?.installed ?? []);
        for (const [position, item] of batch.entries()) {
            const done = result?.files?.[position];
            const bucket = item.change.delete ? summary.deleted : item.change.baseRev === null || item.created ? summary.created : summary.updated;
            bucket.push(item.relative);
            if (item.phase === 0 && item.change.baseRev === null) {
                const localDir = item.change.ref.slice(0, -'sprite.json'.length);
                const remoteDir = typeof done?.path === 'string' && done.path.endsWith('/sprite.json') ? done.path.slice(0, -'sprite.json'.length) : localDir;
                if (remoteDir !== localDir && !sameRef(localDir.slice(0, -1), remoteDir.slice(0, -1))) movedDirs.set(localDir, remoteDir);
                createdSprites.push(localDir, remoteDir);
            }
            for (const warning of done?.warnings ?? []) warnings.push({file: item.relative, ...(typeof warning === 'object' ? warning : {message: String(warning)})});
            if (dryRun) continue;
            if (item.change.delete) { delete manifest.files[item.relative]; continue; }
            manifest.files[item.relative] = {id: done?.ref ?? item.change.ref, path: done?.path ?? item.change.ref, kind: done?.kind,
                rev: done?.rev ?? null, sha256: done?.sha256 ?? null, local: pending.get(item.relative)};
        }
    }
    if (dryRun) for (const item of inlined) if (item) summary.created.push(item.relative);
    if (!dryRun) {
        // costumes created together with their sprite: find them now that they exist
        const missing = [...inlined].filter(Boolean);
        if (missing.length) {
            const after = await listing(request);
            for (const item of missing) {
                const hit = after.find(file => sameRef(item.change.ref, file.path) || (item.relative.endsWith('order.json') && sameRef(item.change.ref, file.path)));
                if (!hit) continue;
                const read = await request('read_file', {ref: hit.id, full: true});
                manifest.files[item.relative] = {id: hit.id, path: hit.path, kind: hit.kind, rev: read.rev, sha256: sha256(bytesOf(read)),
                    local: pending.get(item.relative)};
                summary.created.push(item.relative);
            }
        }
        writeManifest(root, manifest);
    }
    return {...summary, pushed: !dryRun, ...(dryRun ? {dryRun: true} : {}), ...(warnings.length ? {warnings} : {}),
        ...(extensions.length ? {installedExtensions: [...new Set(extensions)]} : {}),
        next: dryRun ? 'gandi push without --dry-run writes these' : 'gandi run --frames 120, then gandi view --output shot.png'};
};
