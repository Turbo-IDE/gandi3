import {compileDsl, getDslGuide, printDsl, type Schema, type VariableBinding} from '@/dsl';
import {DslPrintError} from '@/dsl/printer';
import type {BlockTable, CommentTable, FrameTable} from '@/dsl/blocks';
import {procedureContext} from '@/dsl/procedureContext';
import {FileError, batchMemo, createYielder, type CommitGuard, type FileSource, type RemovalPlan} from './virtualFiles';
import {sha256} from './sha256';
import {encodePng, fromStored, MAX_COLOURS, parsePixelText, toPixelText, toStored} from './pixels';
import {kindForExt} from '@/files/fileTypes';
import {readChunks, encodeWavAsync} from '@/sound2/io/wav';
import type {Score} from '@/sound2/model/types';
import {createTestFile, testFileSources, TEST_ASSET_PREFIX} from './testFiles';
import {compareNormalized} from './dslCompare';
import {DEFAULT_FOLD_LIMITS, expandFoldedLists, type UnresolvedFold} from './foldedLists';
import {isSceneMenuOpcode} from '@/dsl/menuRefs';
import {CORE_CATEGORIES, extensionIdsInSchema, extensionOfOpcode, vmExtensionIds} from '@/dsl/extensionIds';
import coreSchema from '@/dsl/core-schema.json';
import {SHARED_SCENE_KEY, SHARED_SCENE_NAME, sceneError, segment, targetDirectory} from './scenePaths';
import {sceneSources} from './sceneFiles';
import {anySpriteHasName, sceneHasSpriteName, sceneOfPath, sceneTable} from './sceneModel';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface VmProjectOptions {
    codec?: MediaCodec;
    schema?: () => Schema;
    canWrite?: () => boolean;
    context?: {assertCurrent(): void};
    assertCurrent?: () => void;
    /** Notify GUI explorers/collaboration after a committed code-file metadata change. */
    codeFilesChanged?: () => void;
    rig?: (target: Any, prefix: string, guard: () => void) => FileSource[];
    /** 额外已知的扩展 id（扩展库、已装的）：带下划线的扩展 id 按它们做最长前缀还原；不传就只用 schema 和 VM 注册表 */
    knownExtensionIds?: () => Iterable<string>;
}

const identities = new WeakMap<object, number>();
let nextIdentity = 0;
const identity = (value: Any): number | null => {
    if (!value || typeof value !== 'object') return null;
    if (!identities.has(value)) identities.set(value, ++nextIdentity);
    return identities.get(value)!;
};
const rawVariable = (variable: Any): Any => Object.fromEntries(Object.entries(variable ?? {})
    .filter(([key]) => key !== '_slot')); // Compiler slots are runtime caches with cycles, not project state.
const variableState = (owner: Any): Any => Object.entries(owner?.variables ?? {}).map(([id, item]) =>
    [id, identity(item), rawVariable(item)]);
/*
 * Asset assetId is the md5 of the bytes (storage.createAsset hashes; every edit path builds a new asset), so the
 * id plus the byte length identifies the content. Never expand the bytes into a number array: a minute of
 * score audio is ~10 MB, and this runs for every media file on every revision. Assets with no id fall back to a
 * content hash that is computed once per data buffer.
 */
const contentHashes = new WeakMap<object, string>();
const contentTag = (asset: Any): string | undefined => {
    if (asset?.assetId) return asset.assetId;
    const bytes = asset?.data;
    if (!bytes || typeof bytes !== 'object') return undefined;
    let hash = contentHashes.get(bytes);
    if (hash === undefined) contentHashes.set(bytes, hash = sha256(bytes instanceof Uint8Array || bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes)));
    return hash;
};
const assetLength = (asset: Any): number => asset?.data?.byteLength ?? asset?.data?.length ?? 0;
const mediaState = (item: Any): Any => [identity(item), Object.fromEntries(Object.entries(item)
    .filter(([key]) => !['asset', 'skinId', 'soundId'].includes(key))), identity(item.asset),
    item.asset?.assetId, item.asset?.dataFormat, assetLength(item.asset), contentTag(item.asset)];
/*
 * 读积木页时大列表声明折叠成占位（foldedLists.ts）；写回前在这里换成列表现值。
 * 占位的意思是「保持现值」：换不回去（这个作用域里没有这个列表）就拒绝，绝不当空列表创建。
 */
const expandFolded = (value: string, target: Any, stage: Any): {text: string; unresolved: UnresolvedFold[]} => {
    const {text, unresolved} = expandFoldedLists(value, (scope, name) => {
        const owner = scope === 'stage' ? stage : target;
        const found = Object.values(owner?.variables ?? {}).find((item: Any) => item.type === 'list' && item.name === name) as Any;
        return Array.isArray(found?.value) ? found.value : undefined;
    });
    return {text, unresolved};
};
const foldDiagnostics = (unresolved: UnresolvedFold[], path: string) => unresolved.map(item => ({path, code: 'E_FOLDED_LIST',
    message: item.name === '?' ?
        'A folded list placeholder (/* N items */) is only allowed as the initial value of an existing list declaration; read the file with full: true' :
        `The list ${JSON.stringify(item.name)} (${item.scope}) does not exist here, so its folded placeholder (/* N items */) cannot keep its value; read the file with full: true and write the real array`,
    line: item.line, column: 1, severity: 'error' as const}));
const rejectedCompile = (diagnostics: ReturnType<typeof foldDiagnostics>): ReturnType<typeof compileDsl> => ({blocks: null,
    comments: null, frames: null, createdBroadcasts: {}, createdVariables: [], diagnostics, warnings: [], notes: []});

/** 一页积木里用到、schema 里没有的扩展积木：扩展 id → 操作码。扩展 id 带下划线时按已知 id 最长前缀还原（known） */
export const missingExtensionBlocks = (blocks: BlockTable, schema: Schema | undefined,
    knownIds?: Iterable<string>): Map<string, string[]> => {
    const known = schema ?? (coreSchema as Schema);
    const ids = new Set<string>([...extensionIdsInSchema(known as Any), ...(knownIds ?? [])]);
    const missing = new Map<string, string[]>();
    for (const block of Object.values(blocks)) {
        const opcode = block.opcode;
        if (known[opcode] || opcode.startsWith('@') || opcode === 'procedures_definition') continue;
        // 文本输入框的影子积木 opcode 就叫 `text`，不是任何扩展的积木：扩展积木一定是「id_操作」。
        // 注册表里恰好有个 id 也叫 text 的扩展，不先排除的话，带文字的页面都写不回去。
        if (CORE_CATEGORIES.has(opcode)) continue;
        const extension = extensionOfOpcode(opcode, ids);
        if (CORE_CATEGORIES.has(extension) && !ids.has(extension)) continue;
        const list = missing.get(extension) ?? [];
        if (!list.includes(opcode)) list.push(opcode);
        missing.set(extension, list);
    }
    return missing;
};
/**
 * 静态兜底：给没装扩展的积木按「原样」补一份最小 schema，打印成带原始输入名的 `扩展.操作({ 输入名: 值 })`。
 * 回写不丢积木：编译器遇到页面里已有 id 的积木会沿用原来的积木，所以原样写回、改页面其他地方都无损
 * （新写一块没装扩展的积木仍报 E_UNKNOWN_BLOCK）。装上扩展后读到的才是正式写法（位置参数、菜单检查）。
 */
export const withRawSpecs = (schema: Schema | undefined, blocks: BlockTable, knownIds?: Iterable<string>): Schema => {
    const base = schema ?? (coreSchema as Schema);
    const ids = new Set<string>([...extensionIdsInSchema(base as Any), ...(knownIds ?? [])]);
    const extra: Schema = {};
    for (const block of Object.values(blocks)) {
        if (base[block.opcode] || extra[block.opcode]) continue;
        extra[block.opcode] = {shape: 'command', inputs: {}, fields: {}, parameters: [],
            category: extensionOfOpcode(block.opcode, ids)};
    }
    return {...base, ...extra};
};
const allTargets = (vm: Any): Any[] => vm.runtime.scenes?.allOriginalTargets?.() ??
    vm.runtime.targets.filter((target: Any) => target.isOriginal);
/*
 * Project-wide ingredients of every block page's revision: all variables, all procedure definitions, and the
 * block schema (rebuilt from Blockly on each call). Per page this was O(project) and made listing O(pages x project);
 * inside a listing batch (virtualFiles.revisionBatch) it is computed once and reduced to three digests.
 */
const schemaDigests = new WeakMap<object, string>();
const digestOfSchema = (schema: Schema | undefined): string => {
    if (!schema || typeof schema !== 'object') return sha256('null');
    // The editor hands out the same object until the block definitions change: hash a given object once.
    let digest = schemaDigests.get(schema);
    if (digest === undefined) schemaDigests.set(schema, digest = sha256(JSON.stringify(schema)));
    return digest;
};
const projectShared = (vm: Any, schema?: () => Schema): {variables: string; procedures: string; schema: string} =>
    batchMemo(`shared:${identity(vm)}`, () => {
        const owners = allTargets(vm);
        return {
            variables: sha256(JSON.stringify(owners.map(owner => [identity(owner), owner.id, variableState(owner)]))),
            procedures: sha256(JSON.stringify(owners.map(owner => [identity(owner), owner.id,
                Object.values(owner.blocks?._blocks ?? {}).filter((block: Any) => block.opcode?.startsWith('procedures_'))]))),
            schema: digestOfSchema(schema?.())
        };
    });
const currentTarget = (vm: Any, id: string): Any =>
    vm.runtime.scenes?.getTargetInAnyScene?.(id) ?? vm.runtime.getTargetById(id);
const assertOptions = (options: VmProjectOptions): void => {
    options.context?.assertCurrent();
    options.assertCurrent?.();
    if (options.canWrite?.() === false) throw new FileError('E_PERM', 'Project editing is unavailable');
};
/** Wrap a VFS guard so the VM checks identity at its actual (possibly deferred) commit. */
const vmGuard = (check: () => void, guard?: CommitGuard, fileId?: (id: string) => string): CommitGuard => {
    const wrapped = (() => {check(); guard?.();}) as CommitGuard;
    wrapped.committed = (id, postContent) => guard?.committed(fileId && id ? fileId(id) : id, postContent);
    return wrapped;
};

/*
 * 多场景下，舞台变量的新建 / 删除要落到每个场景的舞台表上：runtime.emitTargetVariablesChanged 在事件里做这几步
 * （reviveSceneVar / pruneSceneVar、reconcileStageEdit、syncStageVariables）。这里的写入在「提交回执」之后才发事件，
 * 回执里的修订号就看不到别的场景表的变化，下一次按它撤销 / 写回会 E_CONFLICT；回滚（delete）若只删当前这一张表，
 * 表间 id 集合就不一致。所以提交前（和回滚时）先静默做一遍同样的对齐，事件照旧在提交后发（对齐是幂等的）。
 */
export const alignVariables = (vm: Any, owner: Any, id: string, action: 'add' | 'delete'): void => {
    const scenes = vm.runtime.scenes;
    if (!scenes || !owner?.isStage) return;
    const ownerId = owner.originalTargetId ?? owner.id;
    if (action === 'delete') scenes.pruneSceneVar?.(id);
    else scenes.reviveSceneVar?.(id, ownerId);
    scenes.reconcileStageEdit?.(ownerId, id, action);
    scenes.syncStageVariables?.();
};

/** 还有哪些角色的积木在用这个变量（全局变量看所有场景的角色，含已卸载场景的影子索引）；空数组 = 没人用，可以删。 */
const variableUsers = (vm: Any, owner: Any, id: string, name: string, type: string): string[] => {
    const scanned = owner.isStage ? allTargets(vm) : [owner];
    // 按 id 比，不按名字：角色的局部变量和全局变量可以同名，按名字会把另一个的用法算到这个头上
    void name; void type;
    const uses = (item: Any): boolean => Object.values(item.blocks?._blocks ?? {}).some((block: Any) =>
        Object.values(block?.fields ?? {}).some((field: Any) => field?.id === id));
    const users = scanned.filter(uses).map((item: Any) => item.isStage ? 'Stage' : String(item.getName?.() ?? item.id));
    if (owner.isStage && vm.runtime.scenes?.isVariableUsedByUnloaded?.(id)) users.push('an unloaded scene');
    return users;
};

// Only variables created by this adapter are eligible for cleanup. Never infer ownership from absence in a snapshot.
const ownedVariables = new WeakMap<object, Map<string, {variable: Any; state: string; source: string}>>();
const rememberVariable = (owner: Any, id: string, source: string): void => {
    let owned = ownedVariables.get(owner);
    if (!owned) ownedVariables.set(owner, owned = new Map());
    const variable = owner.variables[id];
    owned.set(id, {variable, state: JSON.stringify(rawVariable(variable)), source});
};

export interface MediaCodec {
    png(bytes: Uint8Array): Promise<ImageData>;
    audio(bytes: Uint8Array): Promise<AudioBuffer>;
    score?(score: Score, options?: ScoreRenderOptions): Promise<AudioBuffer>;
}
/** Optional render format of a score (envelope fields sampleRate / channels). Default 44100 Hz, stereo. */
export interface ScoreRenderOptions {sampleRate?: number; channels?: 1 | 2}

/** Canvas readback does not scale: one source pixel stays one pixel. */
export const browserMediaCodec: MediaCodec = {
    async png(bytes) {
        const image = await createImageBitmap(new Blob([bytes as BlobPart], {type: 'image/png'}));
        try {
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext('2d', {willReadFrequently: true});
            if (!context) throw new FileError('E_MEDIA', 'Canvas 2D is unavailable');
            context.imageSmoothingEnabled = false;
            context.drawImage(image, 0, 0);
            return context.getImageData(0, 0, image.width, image.height);
        } finally { image.close(); }
    },
    async audio(bytes) {
        const context = new AudioContext();
        try { return await context.decodeAudioData(bytes.slice().buffer); }
        finally { await context.close(); }
    },
    score: async (score, options) => {
        const {renderScore} = await import('@/sound2/audio/render');
        return renderScore(score, {sampleRate: options?.sampleRate ?? 44100, channels: options?.channels ?? 2});
    }
};

/** Reject active content and external references before asking the VM to rasterize SVG. */
export const validateSvg = (source: string): void => {
    if (new TextEncoder().encode(source).length > 2 * 1024 * 1024 ||
        /<!DOCTYPE|<!ENTITY|<\s*(?:script|foreignObject|iframe|object|embed|animate|set)\b|\bon[a-z]+\s*=|@import\b|url\(\s*(?!#|["']#)[^)]/i.test(source) ||
        /<\?(?!xml\b)/i.test(source)) {
        throw new FileError('E_MEDIA', 'SVG contains unsafe content or exceeds 2 MiB');
    }
    if (typeof DOMParser !== 'undefined') {
        const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
        const root = doc.documentElement;
        if (root.localName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg' ||
            doc.querySelector('parsererror') || [...doc.querySelectorAll('*')].some(element =>
                [...element.attributes].some(attribute => {
                    if (/^on\w+$/i.test(attribute.name)) return true;
                    if (!/^(?:xlink:)?href$/i.test(attribute.name)) return false;
                    const ref = attribute.value.trim();
                    return !ref.startsWith('#') && !/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+=*$/i.test(ref);
                }))) {
            throw new FileError('E_MEDIA', 'Invalid or unsafe SVG document');
        }
    } else if (!/^\s*(?:<\?xml[^>]*>\s*)?<svg(?:\s|>)/i.test(source)) {
        throw new FileError('E_MEDIA', 'Expected SVG document');
    }
    // No DOMParser in VM tests; reject non-local hrefs on that path too.
    for (const match of source.matchAll(/\b(?:xlink:)?href\s*=\s*["']([^"']*)["']/gi)) {
        const ref = match[1].trim();
        if (!ref.startsWith('#') && !/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+=*$/i.test(ref))
            throw new FileError('E_MEDIA', 'SVG contains an external reference');
    }
};

const svgCentre = (source: string): [number, number] => {
    const explicit = (axis: 'x' | 'y'): number | null => {
        const raw = new RegExp(`<svg[^>]*\\sdata-rotation-center-${axis}\\s*=\\s*["']([^"']+)["']`, 'i')
            .exec(source)?.[1];
        if (raw === undefined || !raw.trim()) return null;
        const value = Number(raw);
        return Number.isFinite(value) ? value : null;
    };
    const centerX = explicit('x');
    const centerY = explicit('y');
    if (centerX !== null && centerY !== null) return [centerX, centerY];
    const viewBox = /<svg[^>]*\sviewBox\s*=\s*["']([^"']+)["']/i.exec(source)?.[1];
    const bounds = viewBox?.trim().split(/[\s,]+/).map(Number);
    if (bounds?.length === 4 && bounds.every(Number.isFinite) && bounds[2] > 0 && bounds[3] > 0)
        return [bounds[0] + bounds[2] / 2, bounds[1] + bounds[3] / 2];
    const dimension = (key: string): number => Number(new RegExp(`<svg[^>]*\\s${key}\\s*=\\s*["']([0-9.]+)`, 'i')
        .exec(source)?.[1]);
    const width = dimension('width');
    const height = dimension('height');
    return [Number.isFinite(width) ? width / 2 : 0, Number.isFinite(height) ? height / 2 : 0];
};

/*
 * 乐谱渲染出来的电平。GM 音色库本身就轻（实测：钢琴力度 127、轨道推子拉满，峰值只有 0.12；
 * 多数乐器 0.2–0.35，鼓 0.45），编辑器里播放也一样轻 —— 不是导出出了错。
 * 写乐谱时把电平报给 AI，太轻的给出建议；envelope 里 normalize: true 时自动把主推子调到峰值约 0.8，
 * 调的是乐谱里的 master.volume（渲染器不限 1），编辑器重新渲染也是这个响度。
 */
export interface ScoreLevels {peak: number; rms: number; quiet?: boolean; suggestedMasterVolume?: number;
    normalized?: {from: number; to: number}}
const NORMALIZE_PEAK = 0.8;
const QUIET_PEAK = 0.3;
/*
 * Walks every sample of the rendered buffer (minutes of stereo audio is tens of millions of samples), so it works in
 * slices and lets the editor thread go between them; cancellation is checked at each slice.
 */
const MEASURE_SLICE = 262144;
const measure = async (buffer: AudioBuffer, assertCurrent: () => void = () => {}): Promise<{peak: number; rms: number}> => {
    let peak = 0;
    let sum = 0;
    let count = 0;
    const breathe = createYielder(6);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
        const data = buffer.getChannelData(c);
        for (let from = 0; from < data.length; from += MEASURE_SLICE) {
            const to = Math.min(data.length, from + MEASURE_SLICE);
            for (let i = from; i < to; i++) {
                const v = data[i];
                const a = v < 0 ? -v : v;
                if (a > peak) peak = a;
                sum += v * v;
            }
            if (to < data.length || c < buffer.numberOfChannels - 1) {
                await breathe();
                assertCurrent();
            }
        }
        count += data.length;
    }
    return {peak, rms: count ? Math.sqrt(sum / count) : 0};
};
const round = (n: number): number => Math.round(n * 1000) / 1000;
/** 主推子按平方作用（和混音台一样）：要把峰值乘 g，推子乘 √g */
const masterFor = (score: Score, gain: number): number => {
    const now = score.master?.volume ?? 1;
    return round(Math.min(8, now * Math.sqrt(gain)));
};
const renderLevelled = async (codec: MediaCodec, score: Score, normalize: boolean,
    assertCurrent: () => void = () => {}, format: ScoreRenderOptions = {}): Promise<{buffer: AudioBuffer;
    score: Score; levels: ScoreLevels}> => {
    assertCurrent();
    let buffer = await codec.score!(score, format);
    assertCurrent();
    let level = await measure(buffer, assertCurrent);
    let normalized: ScoreLevels['normalized'];
    if (normalize && level.peak > 1e-4) {
        const from = score.master?.volume ?? 1;
        /*
         * 调一次不一定落准：主输出上的防爆音在 0.7 以上开始软削，把峰值往下压；音色库第一次渲染的电平
         * 也偶尔和之后差一截。所以按实测再校几轮，落进 ±0.05 就停（最多 3 轮，每轮是一次真渲染）。
         */
        for (let round = 0; round < 3 && Math.abs(level.peak - NORMALIZE_PEAK) > 0.05 && level.peak > 1e-4; round++) {
            score = {...score, master: {limiter: true, ...score.master, volume: masterFor(score, NORMALIZE_PEAK / level.peak)}};
            assertCurrent();
            buffer = await codec.score!(score, format);
            assertCurrent();
            level = await measure(buffer, assertCurrent);
        }
        normalized = {from, to: score.master?.volume ?? from};
    }
    const quiet = level.peak < QUIET_PEAK;
    // 建议值只是起点（没算防爆音的软削）；要准就写 normalize: true
    return {buffer, score, levels: {peak: round(level.peak), rms: round(level.rms),
        ...(quiet ? {quiet, suggestedMasterVolume: masterFor(score, NORMALIZE_PEAK / Math.max(level.peak, 1e-4))} : {}),
        ...(normalized ? {normalized} : {})}};
};
/** 最近一次写乐谱的电平，按文件 id 存，写入工具取走后附在结果里 */
const scoreLevels = new Map<string, ScoreLevels>();
export const takeScoreLevels = (id: string): ScoreLevels | undefined => {
    const hit = scoreLevels.get(id);
    scoreLevels.delete(id);
    return hit;
};

/** 最近一次写积木页的编译回执（警告、提示、规范化是否一致），按文件 id 存，写入工具取走后附在结果里 */
export interface DslReceipt {
    warnings: Array<{code: string; message: string; line: number; column: number; severity: 'error' | 'warning';
        fix?: string; path?: string}>;
    notes: string[];
    normalizedEqualsInput?: boolean;
    firstDifference?: {line: number; input: string; normalized: string};
}
const dslReceipts = new Map<string, DslReceipt>();
/** 新建角色时的一次性提示（取走即清）：角色多了又没分组，建议用「分组//名字」整理 */
const spriteHints = new Map<string, string>();
const SPRITE_GROUP_HINT_AFTER = 10;
/**
 * 新建角色时仍然认「分组//名字」的写法：这里拆成 folder 和纯名字，角色的 name 是纯名字、不带 `//`
 * （VM 载入时不会再替我们拆：导入的旧名字才原样保留前缀）。重名要按拆出来的纯名字查。
 */
const bareSpriteName = (name: string): string => {
    const at = name.indexOf('//');
    return at > 0 ? name.slice(at + 2).trim() : name;
};
const spriteGroupOf = (name: string): string => {
    const at = name.indexOf('//');
    return at > 0 ? name.slice(0, at).trim() : '';
};
export const takeDslReceipt = (id: string): DslReceipt | undefined => {
    const hit = dslReceipts.get(id);
    dslReceipts.delete(id);
    return hit;
};

/** 乐谱 JSON 外面可以包一层 {score, normalize}（新建）或 {assetId, score, normalize}（改已有的） */
const wantsNormalize = (content: string): boolean => {
    try { return JSON.parse(content)?.normalize === true; } catch { return false; }
};

/** sampleRate / channels on the score envelope; absent means the long-standing 44100 Hz stereo. */
const scoreFormat = (content: string): ScoreRenderOptions => {
    let envelope: {sampleRate?: unknown; channels?: unknown};
    try { envelope = JSON.parse(content); } catch { return {}; }
    const result: ScoreRenderOptions = {};
    if (envelope?.sampleRate !== undefined) {
        if (typeof envelope.sampleRate !== 'number' || !Number.isInteger(envelope.sampleRate) ||
            envelope.sampleRate < 8000 || envelope.sampleRate > 48000)
            throw new FileError('E_MEDIA', 'sampleRate must be an integer between 8000 and 48000 (default 44100)',
                undefined, {path: 'sampleRate'});
        result.sampleRate = envelope.sampleRate;
    }
    if (envelope?.channels !== undefined) {
        if (envelope.channels !== 1 && envelope.channels !== 2)
            throw new FileError('E_MEDIA', 'channels must be 1 or 2 (default 2)', undefined, {path: 'channels'});
        result.channels = envelope.channels;
    }
    return result;
};

const DEFAULT_SCORE_RATE = 44100;
const DEFAULT_SCORE_CHANNELS = 2;
/** Sample rate and channel count from the WAV fmt chunk (null when the bytes are not a readable WAV). */
export const wavFormat = (bytes: Uint8Array | undefined): {sampleRate: number; channels: number} | null => {
    if (!bytes || bytes.length < 28 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'RIFF') return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let at = 12; at + 8 <= bytes.length;) {
        const size = view.getUint32(at + 4, true);
        if (String.fromCharCode(...bytes.subarray(at, at + 4)) === 'fmt ') {
            if (size < 8 || at + 8 + 8 > bytes.length) return null;
            return {channels: view.getUint16(at + 10, true), sampleRate: view.getUint32(at + 12, true)};
        }
        at += 8 + size + (size & 1);
    }
    return null;
};
/**
 * The render format an existing sound already has, as score options. Only non-default values are returned, so a
 * 44100 Hz stereo sound keeps the long-standing "no options" call; a read-modify-write of a 22050 Hz mono score
 * (whose envelope may not name the format) must not silently come back as 44100 Hz stereo, four times the size.
 */
const inheritedScoreFormat = (sound: Any): ScoreRenderOptions => {
    let found: {sampleRate: number; channels: number} | null = null;
    try { found = wavFormat(data(sound.asset)); } catch { found = null; }
    const rate = found?.sampleRate ?? sound.rate;
    const result: ScoreRenderOptions = {};
    if (Number.isInteger(rate) && rate >= 8000 && rate <= 48000 && rate !== DEFAULT_SCORE_RATE) result.sampleRate = rate;
    if ((found?.channels === 1 || found?.channels === 2) && found.channels !== DEFAULT_SCORE_CHANNELS) result.channels = found.channels;
    return result;
};
/** The score file's text: the envelope names the render format only when it is not the default one. */
const scoreEnvelope = (assetId: string, score: unknown, format: ScoreRenderOptions): string =>
    JSON.stringify({assetId, score, ...(format.sampleRate !== undefined && format.sampleRate !== DEFAULT_SCORE_RATE ?
        {sampleRate: format.sampleRate} : {}), ...(format.channels !== undefined && format.channels !== DEFAULT_SCORE_CHANNELS ?
        {channels: format.channels} : {})}, null, 2) + '\n';

const INSTRUMENT_TYPES = ['gm', 'builtin', 'drums', 'synth', 'sampler'];
const checkInstrument = (instrument: Any, path: string, required: boolean): void => {
    if (instrument === undefined && !required) return;
    const bad = (message: string, field = ''): never => {
        throw new FileError('E_MEDIA', `${path}${field}: ${message}`, undefined, {path: `${path}${field}`});
    };
    if (!instrument || typeof instrument !== 'object' || Array.isArray(instrument))
        return bad(`instrument is required: {type: 'gm', program: 0} (types: ${INSTRUMENT_TYPES.join(', ')})`);
    if (!INSTRUMENT_TYPES.includes(instrument.type))
        return bad(`must be one of ${INSTRUMENT_TYPES.join(', ')}, got ${JSON.stringify(instrument.type)}`, '.type');
    if (instrument.type === 'gm' && !(Number.isInteger(instrument.program) && instrument.program >= 0 && instrument.program <= 127))
        bad('gm instrument needs an integer program 0-127', '.program');
    if (instrument.type === 'builtin' && !(Number.isInteger(instrument.index) && instrument.index >= 0 && instrument.index <= 20))
        bad('builtin instrument needs an integer index 0-20', '.index');
    if ((instrument.type === 'synth' || instrument.type === 'sampler') &&
        (!instrument.patch || typeof instrument.patch !== 'object'))
        bad(`${instrument.type} instrument needs a patch object`, '.patch');
};

const parseScore = (content: string, assetId?: string): Score => {
    if (new TextEncoder().encode(content).length > 1024 * 1024)
        throw new FileError('E_MEDIA', 'Score exceeds 1 MiB');
    let envelope: {assetId?: unknown; score?: Score};
    try { envelope = JSON.parse(content); } catch { throw new FileError('E_MEDIA', 'Invalid score JSON'); }
    const score = assetId ? envelope?.score : envelope?.score ?? envelope as Score;
    if (!envelope || (assetId && envelope.assetId !== assetId) || !score ||
        !Number.isFinite(score.bpm) || score.bpm < 20 || score.bpm > 400 ||
        !Array.isArray(score.tracks) || !Array.isArray(score.meter) ||
        !Array.isArray(score.key) || !Array.isArray(score.tempoMap) ||
        !score.meter.length || !score.key.length ||
        score.tracks.some(track => !track || !Array.isArray(track.regions) ||
            track.regions.some(region => !region || !Array.isArray(region.notes) ||
                !Number.isFinite(region.at) || !Number.isFinite(region.length) ||
                region.at < 0 || region.length <= 0 ||
                (region.repeat !== undefined && (!Number.isFinite(region.repeat) || region.repeat < 1))))) {
        throw new FileError('E_MEDIA', 'Invalid score or stale sound asset; reread the file');
    }
    // An unknown instrument type reaches the audio graph's default branch and throws E_INTERNAL: reject it here.
    score.tracks.forEach((track, trackIndex) => {
        checkInstrument(track.instrument, `tracks[${trackIndex}].instrument`, true);
        track.regions.forEach((region, regionIndex) =>
            checkInstrument(region.instrument, `tracks[${trackIndex}].regions[${regionIndex}].instrument`, false));
    });
    const minBpm = score.tempoMap.reduce((min, item) => Math.min(min, item?.bpm), score.bpm);
    const maxBeat = score.tracks.reduce((max, track) => track.regions.reduce((end, region) =>
        Math.max(end, region.at + region.length * (region.repeat ?? 1)), max), 0);
    if (!Number.isFinite(minBpm) || minBpm < 20 || !Number.isFinite(maxBeat) ||
        maxBeat < 0 || maxBeat * 60 / minBpm > 300)
        throw new FileError('E_MEDIA', 'Score must have valid tempo and render within five minutes');
    return score;
};

/** The pseudo scene that holds cross-scene sprites (VM sceneId '*'): its directory is /全局~shared. */
const SHARED_SCENE = {id: SHARED_SCENE_KEY, name: SHARED_SCENE_NAME, shared: true}; // @i18n-ignore virtual path
export {targetDirectory};
/** Canonical path of a block page of that target, from its page path ("main", "ai/patrol"). */
export const pageVirtualPath = (directory: string, page: string): string =>
    `${directory}/${page.split('/').map(segment).join('/')}.js`;
const data = (asset: Any): Uint8Array => new Uint8Array(asset?.data ?? []);
const text = (asset: Any): string => asset?.decodeText?.() ?? new TextDecoder().decode(data(asset));
const scriptAssetPrefix = '__gandi3_automation__';
const scriptPath = /^\/自动化\/scripts\/([A-Za-z][A-Za-z0-9_-]{0,63})\.js$/;
const scriptLimit = 256 * 1024;

/** Only the fixed project-scoped automation directory permits VFS file creation. */
export const createVmScript = (vm: Any, path: string, content: string, canWrite?: () => boolean,
    commitGuard?: CommitGuard): void => {
    if (canWrite?.() === false) throw new FileError('E_PERM', 'Project editing is unavailable', path);
    const match = scriptPath.exec(path);
    if (!match) throw new FileError('E_CREATE', 'Only safe JS names in the automation directory can be created', path);
    if (new TextEncoder().encode(content).length > scriptLimit)
        throw new FileError('E_SIZE', 'Script exceeds 256 KiB', path);
    const type = vm.runtime.storage?.AssetType?.JavaScript;
    if (!type) throw new FileError('E_CREATE', 'JavaScript project assets are unavailable', path);
    const name = scriptAssetPrefix + match[1];
    if (vm.getGandiAssetFile(`${name}.js`)) throw new FileError('E_CONFLICT', 'Script already exists', path);
    vm.createGandiAssetFile(name, type, content, {commitGuard: vmGuard(() => {
        if (canWrite?.() === false) throw new FileError('E_PERM', 'Project editing is unavailable', path);
    }, commitGuard, id => `script:${id}`)});
};

/**
 * vm.addCostume / vm.addSound look the sprite up among the running targets only (runtime.getTargetById), so a sprite
 * that lives in a dormant scene cannot receive new costumes or sounds yet. Say so instead of failing with an empty rejection.
 */
const assertRunnableTarget = (vm: Any, target: Any, path: string): void => {
    if (vm.runtime.getTargetById(target.id) !== target)
        throw new FileError('E_SCENE_DORMANT', 'This sprite lives in a scene that is not running, and the VM can only add costumes or sounds to ' +
            'sprites of running scenes. Start the scene (scene_runtime action start), or create the asset in a running scene and move the sprite.',
            path, {sprite: target.id, scene: vm.runtime.scenes?.sceneOf?.(target)?.name});
};

/** VFS creation uses a canonical target path, and returns the new stable file ID. */
/** base64 text of a binary file (what write_file carries for png / wav / mp3) → bytes; a clear error otherwise. */
const base64Bytes = (content: string, path: string, what: string): Uint8Array => {
    const text = content.replace(/\s+/g, '');
    if (!text || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text))
        throw new FileError('E_ENCODING', `${what} content must be base64 (gandi write --file and gandi push encode binary files themselves)`, path);
    return Uint8Array.from(atob(text), char => char.charCodeAt(0));
};
const isPng = (bytes: Uint8Array): boolean => bytes.length > 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte);
/** Width and height from the IHDR chunk (always the first chunk of a PNG). */
const pngSize = (bytes: Uint8Array): [number, number] => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return [view.getUint32(16), view.getUint32(20)];
};
const isWav = (bytes: Uint8Array): boolean => bytes.length > 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.subarray(8, 12)) === 'WAVE';
// ID3 tag, or an MPEG audio frame sync (11 set bits)
const isMp3 = (bytes: Uint8Array): boolean => bytes.length > 4 && (String.fromCharCode(...bytes.subarray(0, 3)) === 'ID3' ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0));
/** The name part of `<dir>/<name>.<ext>` (percent-decoded), or an E_CREATE explaining the rules. */
const createdName = (path: string, dir: string, extension: string, what: string): string => {
    let name: string;
    try { name = decodeURIComponent(path.slice(dir.length, -extension.length)); } catch { throw new FileError('E_CREATE', `Invalid ${what} name`, path); }
    if (!name || name.length > 64 || /[\/\\\x00-\x1f]/.test(name)) throw new FileError('E_CREATE', `Invalid ${what} name (1-64 characters, no slashes)`, path);
    return name;
};
/** A costume or sound with this name exists: say where, and how to replace its content instead. */
const duplicateName = (vm: Any, path: string, what: string, name: string, kinds: string[]): FileError => {
    const dir = path.slice(0, path.lastIndexOf('/') + 1);
    const existing = vmProjectSources(vm).filter(file => kinds.includes(file.kind) && file.path.startsWith(dir) &&
        file.path.slice(dir.length).startsWith(`${segment(name)}~`)).map(file => file.path);
    return new FileError('E_CREATE', `A ${what} named "${name}" already exists${existing.length ? `: ${existing.join(', ')}` : ''}. ` +
        'Write that file (with its rev) to replace its content; creating needs a new name.', path, {existing});
};

export const createVmResource = async (vm: Any, path: string, content: string,
    canWrite?: () => boolean, codec: MediaCodec = browserMediaCodec,
    options: VmProjectOptions & {commitGuard?: CommitGuard} = {}): Promise<string | void> => {
    const check = (): void => {
        assertOptions(options);
        if (canWrite?.() === false) throw new FileError('E_PERM', 'Project editing is unavailable', path);
    };
    const guard = vmGuard(check, options.commitGuard);
    const checkTarget = (target: Any): void => {
        check();
        if (!target || currentTarget(vm, target.id) !== target)
            throw new FileError('E_CONFLICT', 'Project target was replaced', path);
    };
    if (path.startsWith('/自动化/tests/')) { // @i18n-ignore virtual path
        return createTestFile(vm, path, content, check, options.commitGuard);
    }
    if (/^\/自动化\/scripts\//.test(path)) {
        guard();
        createVmScript(vm, path, content, canWrite, vmGuard(check, options.commitGuard));
        const created = vmProjectSources(vm, options).find(file => file.path === path);
        return created?.id;
    }
    check();
    /*
     * 新建角色：在某个场景目录下写 <角色名>/sprite.json（baseRev null）。内容同读到的 sprite.json，
     * 可选 costumes: [{name, svg} | {name, pixels}] 给初始造型（pixels 是 .pixels.txt 的写法；不给就是一个红色方块）。
     * 建在当前编辑的场景里（VM 的 addSprite 只加到编辑场景）。
     */
    // 新积木页 / 积木页文件夹：<角色目录>/<页路径>.js，或 <角色目录>/<文件夹>/（以 / 结尾）
    const owner = vmProjectSources(vm).find(file => file.kind === 'sprite' &&
        path.startsWith(file.path.slice(0, -'sprite.json'.length)));
    if (owner && (path.endsWith('.js') || path.endsWith('/'))) {
        const target = vm.runtime.scenes?.getTargetInAnyScene?.(owner.id.slice('sprite:'.length)) ??
            vm.runtime.getTargetById(owner.id.slice('sprite:'.length));
        const relative = path.slice(owner.path.length - 'sprite.json'.length);
        if (path.endsWith('/')) {
            const folder = pagePathOf(`${relative.slice(0, -1)}.js`);
            if (!folder) throw new FileError('E_CREATE', 'Invalid folder name', path);
            checkTarget(target);
            guard();
            ensurePages(target);
            const folders = new Set<string>(foldersOf(target));
            const parts = folder.split('/');
            for (let i = 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join('/'));
            target.sprite.folders = [...folders];
            guard.committed(`folder:${target.id}:${folder}`);
            options.codeFilesChanged?.();
            vm.emitTargetsUpdate?.();
            return `folder:${target.id}:${folder}`;
        }
        const pagePath = pagePathOf(relative);
        if (!pagePath) throw new FileError('E_CREATE', 'Invalid page name', path);
        checkTarget(target);
        const stage = vm.runtime.getStageForTarget?.(target) ?? vm.runtime.getTargetForStage();
        // Compile the empty prospective page before creating metadata, folders, variables or events.
        const foldedNew = expandFolded(content, target, stage);
        if (foldedNew.unresolved.length)
            throw new FileError('E_DSL', 'DSL validation failed', path, foldDiagnostics(foldedNew.unresolved, path));
        const checked = compileDsl(foldedNew.text, {baseBlocks: {}, baseComments: {}, baseFrames: {}, globalAllowed: !!target.isModule,
            procedureBlocks: procedureContext(target, allTargets(vm)), schema: options.schema?.(), path,
            sceneMenus: sceneMenusOf(vm),
            variables: {self: target === stage ? {} : variables(target), stage: variables(stage)},
            broadcasts: Object.fromEntries(Object.entries(stage?.variables ?? {}).filter(([, item]) =>
                (item as Any).type === 'broadcast_msg').map(([key, item]) => [(item as Any).name, key]))});
        if (checked.blocks && !checked.diagnostics.length) checked.diagnostics.push(...checkVariableFields(
            checked.blocks, [target, stage], checked.createdVariables, Object.values(checked.createdBroadcasts), path));
        if (!checked.blocks || checked.diagnostics.length)
            throw new FileError('E_DSL', 'DSL validation failed', path, checked.diagnostics);
        guard();
        const oldPages = target.codeFiles;
        const pageId = createPage(vm, target, pagePath, false);
        const id = `blocks:${target.id}:${pageId}`;
        let committed = false;
        try {
            const created = vmProjectSources(vm, options).find(file => file.id === id)!;
            const commit = vmGuard(() => checkTarget(target));
            commit.committed = () => {committed = true; guard.committed(id);};
            // Page writes are synchronous; report the whole create before any event or await.
            created.put!(content, commit);
        } catch (error) {
            if (committed) throw error;
            target.codeFiles = oldPages;
            throw error;
        }
        return id;
    }
    const newSprite = /^\/[^/]+\/([^/~]+)\/sprite\.json$/.exec(path);
    if (newSprite) {
        let spec: Any;
        try { spec = JSON.parse(content); } catch { throw new FileError('E_JSON', 'sprite.json must be JSON', path); }
        if (!spec || typeof spec !== 'object' || Array.isArray(spec))
            throw new FileError('E_CREATE', 'sprite.json must be an object, e.g. {"name":"Hero","x":0,"y":0}', path);
        const stage = vm.runtime.getEditingStage?.() ?? vm.runtime.scenes?.editingStage?.() ?? vm.runtime.getTargetForStage();
        /*
         * 场景段可以是任意已加载的场景（/<场景>~id6/…）或 /全局~shared（建成跨场景角色）。
         * 不是编辑场景时，角色先加到编辑场景再用 moveSpriteToScene 搬过去（不切换编辑场景、前台和工作区）。
         */
        const requestedScene = path.split('/')[1];
        const table = sceneTable(vm);
        const destination = table.scenes.length ? sceneOfPath(vm, path) : null;
        if (table.scenes.length && !destination)
            throw new FileError('E_CREATE', 'Create sprites under a scene directory from list_files / list_scenes (or /全局~shared for a cross-scene sprite)', path, // @i18n-ignore virtual path
                {requestedScene, scenes: table.scenes.map(row => row.path), guideTopic: 'project'});
        if (!table.scenes.length) {
            // A VM without scene support: only the editing scene exists
            const stageFile = vmProjectSources(vm).find(file => file.id === `sprite:${stage?.id}`);
            const currentScene = stageFile?.path.split('/')[1];
            if (!currentScene || requestedScene !== currentScene)
                throw new FileError('E_CREATE', 'Create sprites under the exact current editing scene path from list_files', path,
                    {requestedScene, currentScene, guideTopic: 'project'});
        }
        const toShared = destination === 'shared';
        const destScene = destination && destination !== 'shared' ? destination : null;
        if (destScene && destScene.state !== 'live' && destScene.state !== 'dormant')
            throw new FileError('E_SCENE_UNLOADED', `Scene "${destScene.name}" is unloaded: load it before creating sprites in it (scene_runtime load with runner:"host-stage", confirmHostStage:true; a plain load only affects the background runner)`, path,
                {scene: destScene.id, state: destScene.state});
        const inEditingScene = !destScene || destScene.isEditing;
        const nameTaken = (candidate: string): boolean => !table.scenes.length ? !!vm.runtime.getSpriteTargetByExactName(candidate) :
            toShared ? anySpriteHasName(vm, candidate) : sceneHasSpriteName(vm, destScene!.id, candidate);
        for (const key of ['x', 'y', 'size', 'direction']) {
            if (spec[key] !== undefined && (typeof spec[key] !== 'number' || !Number.isFinite(spec[key])))
                throw new FileError('E_CREATE', `${key} must be a finite number`, path);
        }
        if (spec.size !== undefined && spec.size <= 0) throw new FileError('E_CREATE', 'size must be positive', path);
        if (spec.rotationStyle !== undefined && !['all around', 'left-right', "don't rotate"].includes(spec.rotationStyle))
            throw new FileError('E_CREATE', 'Invalid rotationStyle', path);
        let name: string;
        try { name = decodeURIComponent(newSprite[1]); } catch { throw new FileError('E_CREATE', 'Invalid sprite name', path); }
        name = String(spec?.name ?? name).trim();
        // 一个 "分组//名字" 的 // 分隔符可以出现（只一次，两侧非空）；名字里其余的 / 和 \ 仍然拒绝。
        // 目录段会把 / 编码成 %2F，所以这样的名字在路径里不会被切开。
        const folded = name.split('//');
        const foldedOk = folded.length === 1 || (folded.length === 2 && !!folded[0].trim() && !!folded[1].trim());
        if (!name || name.length > 64 || !foldedOk || /[\/\\\x00-\x1f]/.test(folded.join('')) ||
            nameTaken(bareSpriteName(name)) ||
            name === '_stage_' || name === '_mouse_' || name === '_myself_') {
            throw new FileError('E_CREATE', 'Invalid or duplicate sprite name', path);
        }
        const svgs: Array<{name: string; svg?: string; pixels?: string; png?: string; bitmapResolution?: number;
            rotationCenterX?: number; rotationCenterY?: number}> = Array.isArray(spec?.costumes) && spec.costumes.length ?
            spec.costumes : [{name: 'costume1', // @i18n-ignore 作品数据里的造型名
                svg: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><rect width="20" height="20" fill="#e53935"/></svg>'}];
        const storage = vm.runtime.storage;
        const costumes = svgs.map((item, index) => {
            const costumeName = String(item?.name ?? `costume${index + 1}`);
            if (/^\d+$/.test(costumeName)) throw new FileError('E_CREATE', `costumes[${index}]: a costume name that is only digits would be read as a costume number`, path);
            // 像素画：和 .pixels.txt 同一种写法，存成位图造型
            if (typeof item?.pixels === 'string') {
                let stored: ReturnType<typeof toStored>;
                try {
                    const {image, meta} = parsePixelText(item.pixels);
                    stored = toStored(image, meta.scale ?? 1, meta.rotationCenter ?? [image.width / 2, image.height]);
                } catch (error) {
                    throw new FileError('E_PIXELS', `costumes[${index}]: ${(error as Error).message}`, path);
                }
                const bytes = encodePng(stored.image);
                const asset = storage.createAsset(storage.AssetType.ImageBitmap, 'png', bytes, null, true);
                storage.builtinHelper?._store?.(storage.AssetType.ImageBitmap, 'png', bytes, asset.assetId);
                return {name: costumeName, bitmapResolution: stored.resolution, dataFormat: 'png', assetId: asset.assetId,
                    md5ext: `${asset.assetId}.png`, rotationCenterX: stored.rotationCenter[0], rotationCenterY: stored.rotationCenter[1]};
            }
            // 位图：png 是 base64 的 PNG 字节，旋转中心默认在图的正中
            if (typeof item?.png === 'string') {
                const bytes = base64Bytes(item.png, path, `costumes[${index}].png`);
                if (!isPng(bytes)) throw new FileError('E_MEDIA', `costumes[${index}].png is not a PNG file`, path);
                const size = pngSize(bytes);
                const asset = storage.createAsset(storage.AssetType.ImageBitmap, 'png', bytes, null, true);
                storage.builtinHelper?._store?.(storage.AssetType.ImageBitmap, 'png', bytes, asset.assetId);
                const resolution = Number(item.bitmapResolution ?? 1) === 2 ? 2 : 1;
                return {name: costumeName, bitmapResolution: resolution, dataFormat: 'png', assetId: asset.assetId,
                    md5ext: `${asset.assetId}.png`, rotationCenterX: Number(item.rotationCenterX ?? size[0] / 2),
                    rotationCenterY: Number(item.rotationCenterY ?? size[1] / 2)};
            }
            if (typeof item?.svg !== 'string') throw new FileError('E_CREATE', `costumes[${index}] needs svg (SVG text), pixels (pixel art text) or png (base64 PNG)`, path);
            validateSvg(item.svg);
            const bytes = new TextEncoder().encode(item.svg);
            const asset = storage.createAsset(storage.AssetType.ImageVector, 'svg', bytes, null, true);
            // 按 JSON 加的角色，造型由 VM 按 md5 从存储里取：先放进内置存储，取的时候本地就有
            storage.builtinHelper?._store?.(storage.AssetType.ImageVector, 'svg', bytes, asset.assetId);
            const [rotationCenterX, rotationCenterY] = svgCentre(item.svg);
            return {name: costumeName, bitmapResolution: 1, dataFormat: 'svg',
                assetId: asset.assetId, md5ext: `${asset.assetId}.svg`, rotationCenterX, rotationCenterY};
        });
        const group = spriteGroupOf(name);
        const sprite = {isStage: false, name: bareSpriteName(name), x: Number(spec?.x ?? 0), y: Number(spec?.y ?? 0),
            size: Number(spec?.size ?? 100), direction: Number(spec?.direction ?? 90), visible: spec?.visible !== false,
            draggable: !!spec?.draggable, rotationStyle: String(spec?.rotationStyle ?? 'all around'),
            currentCostume: 0, costumes, sounds: [], blocks: {}, variables: {}, lists: {}, broadcasts: {}, comments: {},
            volume: 100, layerOrder: 1, ...(group ? {gandi: {folder: group}} : {})};
        const previous = vm.editingTarget;
        const previousSceneId = vm.runtime.scenes?.editingId ?? null;
        const knownIds = new Set<string>(allTargets(vm).map((item: Any) => item.id));
        guard();
        const placing = !inEditingScene || toShared; // 加到编辑场景之后还要搬 / 设成跨场景角色
        const addGuard = vmGuard(() => {
            checkTarget(stage);
            if ((vm.runtime.getEditingStage?.() ?? vm.runtime.scenes?.editingStage?.() ?? vm.runtime.getTargetForStage()) !== stage)
                throw new FileError('E_CONFLICT', 'Editing scene changed during sprite creation', path);
            if (nameTaken(bareSpriteName(name))) throw new FileError('E_CONFLICT', 'Sprite name was taken during loading', path);
            if (destScene) {
                const live = sceneTable(vm).scenes.find(row => row.id === destScene.id);
                if (!live || (live.state !== 'live' && live.state !== 'dormant'))
                    throw new FileError('E_CONFLICT', 'The destination scene changed during sprite creation', path);
            }
        }, options.commitGuard, id => `sprite:${id}`);
        // 回执等名字和归属都定下来再报（rev 里有路径）：VM 在提交时给的名字可能被加了数字后缀（见下），路径也会随搬场景变
        addGuard.committed = () => {};
        await vm.addSprite(JSON.stringify(sprite), false, {commitGuard: addGuard});
        const created = allTargets(vm).find((item: Any) => !item.isStage && !knownIds.has(item.id));
        if (!created) throw new FileError('E_CREATE', 'Sprite was not added', path);
        // addSprite 会把编辑目标切到新角色；AI 建角色不该把用户的视野拽走
        if (previous && previous !== created && vm.editingTarget === created && vm.runtime.getTargetById(previous.id))
            vm.setEditingTarget(previous.id);
        try {
            if (placing) {
                if (toShared) {
                    if (!vm.setSpriteScenes(created.id, '*')) throw new FileError('E_CREATE', 'The sprite could not become a cross-scene sprite', path);
                } else {
                    try { vm.moveSpriteToScene(created.id, destScene!.id); } catch (error) { throw sceneError(error); }
                }
            }
            /*
             * VM 装角色时会按「所有在场场景的角色名」去重（后台在跑的场景里有同名角色就改成 名字2），而同名只在同一场景内才算冲突。
             * 前面已按场景内重名查过：名字在这个角色自己的场景里是空的，就改回请求的名字。
             */
            const wantedName = bareSpriteName(name);
            if (created.sprite.name !== wantedName) {
                const taken = toShared ? allTargets(vm).some((item: Any) => item !== created && !item.isStage && item.getName() === wantedName) :
                    table.scenes.length ? sceneHasSpriteName(vm, vm.runtime.scenes.sceneIdOf(created), wantedName, created.id) : false;
                if (!taken) {
                    created.sprite.name = wantedName;
                    vm.emitTargetsUpdate?.();
                }
            }
            // 搬动可能动到编辑目标 / 编辑场景：原样放回，用户的视野不变
            if (previousSceneId !== null && vm.runtime.scenes?.editingId !== previousSceneId)
                try { vm.setEditingScene(previousSceneId); } catch { /* the scene is gone */ }
            if (previous && vm.editingTarget !== previous && vm.runtime.getTargetById(previous.id))
                vm.setEditingTarget(previous.id);
        } catch (error) {
            // 半路失败：不留下一个多出来的角色
            try { vm.deleteSprite(created.id); } catch { /* best effort */ }
            throw error;
        }
        options.commitGuard?.committed(`sprite:${created.id}`);
        const spriteCount = allTargets(vm).filter((item: Any) => !item.isStage).length;
        if (spriteCount > SPRITE_GROUP_HINT_AFTER && !name.includes('//')) {
            spriteHints.set(`sprite:${created.id}`, `The project now has ${spriteCount} sprites and this name has no group. ` +
                'Organize them by naming sprites "group//name" (e.g. "Enemies//Slime"); list_files shows the folder of each sprite.');
        }
        return `sprite:${created.id}`;
    }
    // 新的代码文件：/代码/<名字>.<后缀> 在根目录；/代码/<角色>/<文件夹…>/<名字>.<后缀> 挂在角色下（舞台写「舞台」）。
    // 后缀不限，认得的几种（js py json glsl）有自己的类型，其余是通用文件
    if (path.startsWith('/代码/')) { // @i18n-ignore virtual path
        let parts: string[];
        try { parts = path.slice('/代码/'.length).split('/').map(part => decodeURIComponent(part)); } catch { // @i18n-ignore virtual path
            throw new FileError('E_CREATE', 'Invalid code file path', path);
        }
        const match = /^([^\\\x00-\x1f]+)\.([A-Za-z0-9]{1,8})$/.exec(parts[parts.length - 1] ?? '');
        if (!match || parts.some(part => !part || part === '.' || part === '..' || /[\\\x00-\x1f]/.test(part)))
            throw new FileError('E_CREATE', 'Name a code file /代码/<name>.<ext>, or /代码/<sprite or 舞台>/<folders…>/<name>.<ext>', path); // @i18n-ignore virtual path
        const storage = vm.runtime.storage;
        const type = storage?.AssetType?.[kindForExt(match[2])];
        if (!type) throw new FileError('E_CREATE', 'This file type is unavailable', path);
        let owner = '';
        if (parts.length > 1) {
            const who = parts[0];
            const target = who === '舞台' ? vm.runtime.getTargetForStage?.() : // @i18n-ignore virtual path
                vm.runtime.targets.find((item: Any) => item.isOriginal && !item.isStage && item.getName() === who);
            if (!target) throw new FileError('E_CREATE', `No sprite named ${who} in the running scene; files live at the root or under a sprite`, path);
            owner = target.id;
        }
        const folder = parts.slice(1, -1).join('/');
        const before = new Set(vm.runtime.gandi.assets);
        try {
            vm.createGandiAssetFile(match[1], type, content, {owner, folder, commitGuard: vmGuard(() => {
                if (canWrite?.() === false) throw new FileError('E_PERM', 'Project editing is unavailable', path);
            }, options.commitGuard, id => `code:${id}`)}, match[2].toLowerCase());
        } catch (error) {
            if (error instanceof FileError) throw error;
            throw new FileError('E_CONFLICT', (error as Error).message, path);
        }
        const made = vm.runtime.gandi.assets.find((asset: Any) => !before.has(asset));
        return `code:${made?.id}`;
    }
    if (path.endsWith('.score.json')) {
        const targetFile = vmProjectSources(vm).find(file => file.kind === 'sprite' &&
            path.startsWith(file.path.replace(/\/sprite\.json$/, '/声音/')));
        if (!targetFile) throw new FileError('E_CREATE', 'Create a score under an existing target sound directory', path);
        const targetId = targetFile.id.slice('sprite:'.length);
        const target = vm.runtime.scenes?.getTargetInAnyScene?.(targetId) ?? vm.runtime.getTargetById(targetId);
        if (!target) throw new FileError('E_CONFLICT', 'Project target was replaced', path);
        const prefix = targetFile.path.slice(0, -'sprite.json'.length) + '声音/'; // @i18n-ignore virtual path
        let name: string;
        try { name = decodeURIComponent(path.slice(prefix.length, -'.score.json'.length)); }
        catch { throw new FileError('E_CREATE', 'Invalid sound name', path); }
        if (!name || name.length > 64 || /[\/\\\x00-\x1f]/.test(name)) throw new FileError('E_CREATE', 'Invalid sound name', path);
        if (target.getSounds().some((item: Any) => item.name === name)) throw duplicateName(vm, path, 'sound', name, ['score', 'audio']);
        if (!codec.score) throw new FileError('E_MEDIA', 'Score rendering is unavailable', path);
        const {buffer, score, levels} = await renderLevelled(codec, parseScore(content), wantsNormalize(content),
            () => checkTarget(target), scoreFormat(content));
        if (canWrite?.() === false || (vm.runtime.scenes?.getTargetInAnyScene?.(targetId) ??
            vm.runtime.getTargetById(targetId)) !== target) throw new FileError('E_CONFLICT', 'Project changed while rendering', path);
        checkTarget(target);
        const bytes = await encodeWavAsync(buffer, {gsco: score});
        checkTarget(target);
        const storage = vm.runtime.storage;
        const asset = storage.createAsset(storage.AssetType.Sound, 'wav', bytes, null, true);
        const sound: Any = {name, dataFormat: 'wav', asset, assetId: asset.assetId, md5: `${asset.assetId}.wav`};
        const commit = vmGuard(() => {checkTarget(target);
            if (target.getSounds().some((item: Any) => item.name === name))
                throw new FileError('E_CONFLICT', 'Sound name was taken during rendering', path);
        }, options.commitGuard, id => `score:${targetId}:${id}`);
        commit.committed = id => options.commitGuard?.committed(`score:${targetId}:${id}`,
            JSON.stringify({assetId: sound.assetId, score}, null, 2) + '\n');
        commit();
        assertRunnableTarget(vm, target, path);
        await vm.addSound(sound, targetId, {origin: 'agent', commitGuard: commit});
        if (!sound.id) throw new FileError('E_MEDIA', 'Sound was not added', path);
        scoreLevels.set(`score:${targetId}:${sound.id}`, levels);
        return `score:${targetId}:${sound.id}`;
    }
    // 新的声音：<角色>/声音/<名字>.wav|.mp3，内容是 base64 的音频文件
    const audioMatch = /\.(wav|mp3)$/i.exec(path);
    if (audioMatch) {
        const targetFile = vmProjectSources(vm).find(file => file.kind === 'sprite' &&
            path.startsWith(file.path.replace(/\/sprite\.json$/, '/声音/'))); // @i18n-ignore virtual path
        if (!targetFile) throw new FileError('E_CREATE', 'Create a sound under an existing sprite: <sprite>/声音/<name>.wav', path); // @i18n-ignore virtual path
        const targetId = targetFile.id.slice('sprite:'.length);
        const target = vm.runtime.scenes?.getTargetInAnyScene?.(targetId) ?? vm.runtime.getTargetById(targetId);
        if (!target) throw new FileError('E_CONFLICT', 'Project target was replaced', path);
        const format = audioMatch[1].toLowerCase();
        const name = createdName(path, targetFile.path.slice(0, -'sprite.json'.length) + '声音/', audioMatch[0], 'sound'); // @i18n-ignore virtual path
        if (target.getSounds().some((item: Any) => item.name === name)) throw duplicateName(vm, path, 'sound', name, ['score', 'audio']);
        const bytes = base64Bytes(content, path, 'Audio');
        if (format === 'wav' ? !isWav(bytes) : !isMp3(bytes)) throw new FileError('E_MEDIA', `Expected ${format.toUpperCase()} bytes`, path);
        // 先解码一遍：坏文件在这里报错，不会变成一个放不出声的声音
        let buffer: AudioBuffer;
        try { buffer = await codec.audio(bytes); } catch (error) {
            throw new FileError('E_MEDIA', `The ${format} file could not be decoded: ${(error as Error).message}`, path);
        }
        checkTarget(target);
        const storage = vm.runtime.storage;
        const asset = storage.createAsset(storage.AssetType.Sound, format, bytes, null, true);
        const sound: Any = {name, dataFormat: format, asset, assetId: asset.assetId, md5: `${asset.assetId}.${format}`,
            rate: buffer.sampleRate, sampleCount: buffer.length};
        const commit = vmGuard(() => {checkTarget(target);
            if (target.getSounds().some((item: Any) => item.name === name))
                throw new FileError('E_CONFLICT', 'Sound name was taken during decoding', path);
        }, options.commitGuard, id => `sound:${targetId}:${id}`);
        commit();
        assertRunnableTarget(vm, target, path);
        await vm.addSound(sound, targetId, {origin: 'agent', commitGuard: commit});
        if (!sound.id) throw new FileError('E_MEDIA', 'Sound was not added', path);
        return `sound:${targetId}:${sound.id}`;
    }
    // 新的位图造型：<角色>/造型/<名字>.png，内容是 base64 的 PNG；旋转中心在图的正中（要指定就用 .pixels.txt）
    if (path.endsWith('.png')) {
        const orderFile = vmProjectSources(vm).find(file => file.kind === 'order' &&
            path.startsWith(file.path.replace(/\/造型\/order\.json$/, '/造型/'))); // @i18n-ignore virtual path
        if (!orderFile) throw new FileError('E_CREATE', 'Create a PNG costume under an existing sprite: <sprite>/造型/<name>.png', path); // @i18n-ignore virtual path
        const targetId = orderFile.id.slice('costume-order:'.length);
        const target = vm.runtime.scenes?.getTargetInAnyScene?.(targetId) ?? vm.runtime.getTargetById(targetId);
        if (!target) throw new FileError('E_CONFLICT', 'Project target was replaced', path);
        const name = createdName(path, orderFile.path.slice(0, -'order.json'.length), '.png', 'costume');
        if (/^\d+$/.test(name)) throw new FileError('E_CREATE', 'A costume name that is only digits would be read as a costume number', path);
        if (target.getCostumes().some((item: Any) => item.name === name)) throw duplicateName(vm, path, 'costume', name, ['svg', 'png', 'pixels']);
        const bytes = base64Bytes(content, path, 'PNG');
        if (!isPng(bytes)) throw new FileError('E_MEDIA', 'Expected PNG bytes', path);
        const [width, height] = pngSize(bytes);
        if (!width || !height || width > 8192 || height > 8192) throw new FileError('E_MEDIA', 'PNG dimensions out of range', path);
        const storage = vm.runtime.storage;
        const asset = storage.createAsset(storage.AssetType.ImageBitmap, 'png', bytes, null, true);
        const costume = {name, dataFormat: 'png', asset, assetId: asset.assetId, md5: `${asset.assetId}.png`,
            rotationCenterX: width / 2, rotationCenterY: height / 2, bitmapResolution: 1};
        const commit = vmGuard(() => {checkTarget(target);
            if (target.getCostumes().some((item: Any) => item.name === name))
                throw new FileError('E_CONFLICT', 'Costume name was taken during loading', path);
        }, options.commitGuard, id => `costume:${targetId}:${id}`);
        commit();
        assertRunnableTarget(vm, target, path);
        await vm.addCostume(costume.md5, costume, targetId, undefined, false, {origin: 'agent', commitGuard: commit});
        const created = target.getCostumes().find((item: Any) => item === costume) ??
            target.getCostumes().find((item: Any) => item.assetId === asset.assetId && item.name === name);
        if (!created?.id) throw new FileError('E_MEDIA', 'Costume was not added', path);
        return `costume:${targetId}:${created.id}`;
    }
    // 新的像素画造型：<角色>/造型/<名字>.pixels.txt → 位图造型（PNG）
    if (path.endsWith('.pixels.txt')) {
        const orderFile = vmProjectSources(vm).find(file => file.kind === 'order' &&
            path.startsWith(file.path.replace(/\/造型\/order\.json$/, '/造型/'))); // @i18n-ignore virtual path
        if (!orderFile) throw new FileError('E_CREATE', 'Create pixel art under an existing sprite costume directory', path);
        const targetId = orderFile.id.slice('costume-order:'.length);
        const target = vm.runtime.scenes?.getTargetInAnyScene?.(targetId) ?? vm.runtime.getTargetById(targetId);
        const dir = orderFile.path.slice(0, -'order.json'.length);
        let name: string;
        try { name = decodeURIComponent(path.slice(dir.length, -'.pixels.txt'.length)); } catch {
            throw new FileError('E_CREATE', 'Invalid costume name', path);
        }
        if (!name || name.length > 64 || /[\/\\\x00-\x1f]/.test(name) || /^\d+$/.test(name)) {
            throw new FileError('E_CREATE', 'Invalid costume name (names that are only digits are not allowed: "switch costume to 3" would pick the 3rd costume)', path);
        }
        if (target.getCostumes().some((item: Any) => item.name === name)) throw duplicateName(vm, path, 'costume', name, ['svg', 'png', 'pixels']);
        let parsed: ReturnType<typeof parsePixelText>;
        try { parsed = parsePixelText(content); } catch (error) {
            throw new FileError('E_PIXELS', (error as Error).message, path);
        }
        const {image, meta} = parsed;
        let stored: ReturnType<typeof toStored>;
        try {
            stored = toStored(image, meta.scale ?? 1, meta.rotationCenter ?? [image.width / 2, image.height]);
        } catch (error) {
            throw new FileError('E_PIXELS', (error as Error).message, path);
        }
        const bytes = encodePng(stored.image);
        const storage = vm.runtime.storage;
        const asset = storage.createAsset(storage.AssetType.ImageBitmap, 'png', bytes, null, true);
        const costume = {name, dataFormat: 'png', asset, assetId: asset.assetId, md5: `${asset.assetId}.png`,
            rotationCenterX: stored.rotationCenter[0], rotationCenterY: stored.rotationCenter[1],
            bitmapResolution: stored.resolution};
        const commit = vmGuard(() => {checkTarget(target);
            if (target.getCostumes().some((item: Any) => item.name === name))
                throw new FileError('E_CONFLICT', 'Costume name was taken during loading', path);
        }, options.commitGuard, id => `pixels:${targetId}:${id}`);
        commit.committed = id => {
            if (meta.palette) pixelPalettes.set(costume.assetId, meta.palette);
            options.commitGuard?.committed(`pixels:${targetId}:${id}`);
        };
        commit();
        assertRunnableTarget(vm, target, path);
        await vm.addCostume(costume.md5, costume, targetId, undefined, false,
            {origin: 'agent', commitGuard: commit});
        const created = target.getCostumes().find((item: Any) => item === costume) ??
            target.getCostumes().find((item: Any) => item.assetId === asset.assetId && item.name === name);
        if (!created?.id) throw new FileError('E_MEDIA', 'Costume was not added', path);
        return `pixels:${targetId}:${created.id}`;
    }
    const targetFile = vmProjectSources(vm).find(file => file.kind === 'order' &&
        path.startsWith(file.path.replace(/\/造型\/order\.json$/, '/造型/')) &&
        path.endsWith('.svg'));
    if (!targetFile) throw new FileError('E_CREATE', 'Nothing can be created at this path. Creatable: <scene>/<sprite>/sprite.json, ' +
        '<sprite>/<page>.js, <sprite>/造型/<name>.svg|png|pixels.txt, <sprite>/声音/<name>.wav|mp3|score.json, ' + // @i18n-ignore virtual path
        '/代码/<name>.<ext>, /自动化/tests/<name>.json. Rig sections (<sprite>/装配/<object>/物理|碰撞体|光源|材质|粒子.json, ' + // @i18n-ignore virtual path
        'stage 场景设置/*.json) appear once their extension is installed (gandi install gandiPhysics / gandiLighting / gandiParticles; ' + // @i18n-ignore virtual path
        'gandi push does it for you): then write them with their rev', path,
    {guideTopic: 'project'});
    const targetId = targetFile.id.slice('costume-order:'.length);
    const target = vm.runtime.scenes?.getTargetInAnyScene?.(targetId) ?? vm.runtime.getTargetById(targetId);
    if (!target) throw new FileError('E_CONFLICT', 'Project target was replaced', path);
    const prefix = targetFile.path.slice(0, -'order.json'.length);
    const encoded = path.slice(prefix.length, -'.svg'.length);
    let name: string;
    try { name = decodeURIComponent(encoded); } catch { throw new FileError('E_CREATE', 'Invalid costume name', path); }
    if (!name || name.length > 64 || /[\/\\\x00-\x1f]/.test(name)) throw new FileError('E_CREATE', 'Invalid costume name', path);
    if (target.getCostumes().some((item: Any) => item.name === name)) throw duplicateName(vm, path, 'costume', name, ['svg', 'png', 'pixels']);
    validateSvg(content);
    const storage = vm.runtime.storage;
    const asset = storage.createAsset(storage.AssetType.ImageVector, 'svg',
        new TextEncoder().encode(content), null, true);
    const [rotationCenterX, rotationCenterY] = svgCentre(content);
    const costume = {name, dataFormat: 'svg', asset, assetId: asset.assetId,
        md5: `${asset.assetId}.svg`, rotationCenterX, rotationCenterY, bitmapResolution: 1};
    const commit = vmGuard(() => {checkTarget(target);
        if (target.getCostumes().some((item: Any) => item.name === name))
            throw new FileError('E_CONFLICT', 'Costume name was taken during loading', path);
    }, options.commitGuard, id => `costume:${targetId}:${id}`);
    commit();
    assertRunnableTarget(vm, target, path);
    await vm.addCostume(costume.md5, costume, targetId, undefined, false,
        {origin: 'agent', commitGuard: commit});
    const created = target.getCostumes().find((item: Any) => item === costume) ??
        target.getCostumes().find((item: Any) => item.assetId === asset.assetId && item.name === name);
    if (!created?.id) throw new FileError('E_MEDIA', 'Costume was not added', path);
    return `costume:${targetId}:${created.id}`;
};

/** 字符画写回时用的色板，按写出来的资源 id 记（资源换了——别人在画板里改过——就不再沿用） */
const pixelPalettes = new Map<string, Map<string, string>>();
const pixelColourCounts = new WeakMap<object, number>();

/** Node 里没有 ImageData：VM 只读 width / height / data，给个同形的就行 */
class ImageDataLike {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8ClampedArray;
    constructor(image: {width: number; height: number; data: Uint8ClampedArray}) {
        this.width = image.width;
        this.height = image.height;
        this.data = image.data;
    }
}

/** 浏览器里 VM 要真的 ImageData（putImageData 认类型）；Node 里用同形的对象 */
const toImageData = (image: {width: number; height: number; data: Uint8ClampedArray}): Any =>
    typeof ImageData === 'function' ? new ImageData(new Uint8ClampedArray(image.data), image.width, image.height) :
        new ImageDataLike(image);

/** 换一张位图造型的像素（等 VM 真的换完：画板、舞台都拿到新图） */
const putBitmap = async (vm: Any, target: Any, costume: Any, bitmap: {width: number; height: number; data: Uint8ClampedArray},
    centerX = costume.rotationCenterX, centerY = costume.rotationCenterY,
    resolution = costume.bitmapResolution || 1, commitGuard?: CommitGuard): Promise<void> => {
    if (!bitmap.width || !bitmap.height || bitmap.width > 8192 || bitmap.height > 8192)
        throw new FileError('E_MEDIA', 'Bitmap dimensions out of range');
    if (!vm.runtime.renderer) {
        /*
         * 没有渲染器（无头、Node 测试）：VM 的 updateBitmapById 要画布和渲染器，直接跳过不做事。
         * 这里自己编 PNG、换资源，发同样的通知（资源库、造型条、targetsUpdate）。
         */
        const storage = vm.runtime.storage;
        const asset = storage.createAsset(storage.AssetType.ImageBitmap, 'png',
            encodePng({width: bitmap.width, height: bitmap.height, data: bitmap.data}), null, true);
        commitGuard?.();
        costume.editSeq = (costume.editSeq || 0) + 1;
        costume.loadSeq = (costume.loadSeq || 0) + 1;
        costume.assetUnInit = false;
        delete costume.broken;
        costume.asset = asset;
        Object.assign(costume, {dataFormat: 'png', assetId: costume.asset.assetId, md5: `${costume.asset.assetId}.png`,
            rotationCenterX: centerX, rotationCenterY: centerY, bitmapResolution: resolution, size: [bitmap.width, bitmap.height]});
        if (vm.runtime.library?.onContentChanged) {
            vm.runtime.library.onContentChanged(target, costume, 'costume', {origin: 'agent',
                committed: () => commitGuard?.committed()});
        } else commitGuard?.committed();
        vm.runtime.emitTargetCostumeChanged?.(target.originalTargetId ?? target.id, ['update', costume.id, {
            assetId: costume.assetId, origin: 'agent'}]);
        vm.emitTargetsUpdate?.();
        return;
    }
    const pending = vm.updateBitmapById(target.id, costume.id, bitmap, centerX, centerY, resolution,
        {origin: 'agent', commitGuard});
    if (!pending?.then) throw new FileError('E_CAS_UNSUPPORTED', 'VM lacks guarded asynchronous bitmap completion');
    await pending;
};

const pagesOf = (target: Any): Any => {
    if (target.codeFiles?.files?.length) return target.codeFiles;
    // Legacy projects have no page metadata. Listing or reading must not mutate a project.
    const id = `main-${target.id}`;
    const assign: Record<string, string> = {};
    for (const block of Object.values(target.blocks._blocks) as Any[]) {
        if (block.topLevel && !block.shadow) assign[block.id] = id;
    }
    return {files: [{id, path: '', order: 0}], assign};
};

/**
 * 角色的文件夹清单：造型、声音、积木页共用的那一份（VM 的 sprite.folders）。
 * 积木页的 path 里带着它所在的文件夹，空文件夹只记在这份清单里。
 */
const foldersOf = (target: Any): string[] => [...(target.sprite?.folders ?? [])];

/** 角色自己那一页（排第一的那页） */
const rootPageOf = (target: Any): string =>
    pagesOf(target).files.slice().sort((a: Any, b: Any) => a.order - b.order)[0]?.id;

/** 真正要改分页时才给老作品补上分页信息（只读列出、读文件不改作品） */
const ensurePages = (target: Any): Any => {
    if (!target.codeFiles?.files?.length) {
        const pages = pagesOf(target);
        target.codeFiles = {files: pages.files.map((item: Any) => ({...item})), assign: {...pages.assign}};
    }
    target.codeFiles.assign ??= {};
    return target.codeFiles;
};

/*
 * Costume / sound removal (virtual file delete). Same VM semantics as the editor's asset strip: a sprite keeps at
 * least one costume, the current costume index follows the deletion, the library and collaboration layer are
 * notified. Blocks that name the asset are not blocked, but reported back as warnings (the block would
 * silently do nothing at run time).
 */
export interface AssetReference {target: string; page: string; block: string; opcode: string}
export interface RemovalInfo {
    warnings?: Array<{code: string; message: string; references: AssetReference[]}>;
}
const REFERENCE_FIELDS: Record<'costume' | 'sound', Record<string, string>> = {
    costume: {looks_costume: 'COSTUME', looks_backdrops: 'BACKDROP'},
    sound: {sound_sounds_menu: 'SOUND_MENU'}
};
const assetReferences = (vm: Any, target: Any, kind: 'costume' | 'sound', name: string): AssetReference[] => {
    const result: AssetReference[] = [];
    // A backdrop is also named from every sprite; a sprite costume only from its own scripts.
    const owners: Any[] = target.isStage && kind === 'costume' ? allTargets(vm) : [target];
    for (const owner of owners) {
        const blocks = owner.blocks?._blocks ?? {};
        const pages = pagesOf(owner);
        const first = pages.files.slice().sort((a: Any, b: Any) => a.order - b.order)[0]?.id;
        for (const block of Object.values(blocks) as Any[]) {
            const field = REFERENCE_FIELDS[kind][block.opcode];
            if (!field || block.fields?.[field]?.value !== name) continue;
            let top = block;
            for (let hops = 0; top.parent && blocks[top.parent] && hops < 10000; hops++) top = blocks[top.parent];
            const page = pages.files.find((item: Any) => item.id === (pages.assign[top.id] ?? first))?.path || 'main';
            result.push({target: owner.getName(), page, block: block.id, opcode: block.opcode});
            if (result.length >= 20) return result;
        }
    }
    return result;
};
const referenceWarning = (kind: 'costume' | 'sound', name: string, references: AssetReference[]): RemovalInfo => ({
    warnings: references.length ? [{code: 'W_ASSET_REFERENCED', references,
        message: `${kind === 'costume' ? 'Costume' : 'Sound'} "${name}" was deleted but ${references.length}${
            references.length >= 20 ? '+' : ''} block(s) still name it; those blocks now do nothing. Fix or remove them.`}] : undefined
});
/** The costume/sound recycle bin lives in the editor (it needs IndexedDB and the live VM); the editor injects it. */
export type AssetRecycler = (targetId: string, kind: 'costume' | 'sound', index: number) => unknown;
let recycleAsset: AssetRecycler | null = null;
export const setAssetRecycler = (recycler: AssetRecycler | null): void => {recycleAsset = recycler;};
/** Same as the editor's delete: keep the bytes before the VM drops the asset. Never blocks the delete. */
const rememberAsset = (target: Any, kind: 'costume' | 'sound', index: number): void => {
    try { void Promise.resolve(recycleAsset?.(target.id, kind, index)).catch(() => {}); } catch { /* the delete wins */ }
};
/** Costumes a batch may still delete: the ones the sprite has, minus those earlier deletions of the batch already count. */
const assertCostumeRemovable = (target: Any, path: string, plan?: RemovalPlan): void => {
    const key = `costumes:${target.id}`;
    const going = plan?.tally.get(key) ?? 0;
    if (target.getCostumes().length - going <= 1) {
        throw new FileError('E_LAST_COSTUME', 'A sprite or stage must keep at least one costume; add another one first, ' +
            (going ? `(this batch already deletes ${going} of its costumes) ` : '') +
            'or delete the whole sprite with its sprite.json', path, {fix: 'Create a replacement costume first, then delete this one'});
    }
    plan?.tally.set(key, going + 1);
};
const removeCostume = (vm: Any, target: Any, costume: Any, path: string, guardTarget: () => void,
    commitGuard?: CommitGuard): RemovalInfo => {
    guardTarget();
    const costumes: Any[] = target.getCostumes();
    const index = costumes.indexOf(costume);
    if (index < 0) throw new FileError('E_CONFLICT', 'Costume was replaced; list files again', path);
    assertCostumeRemovable(target, path);
    const references = assetReferences(vm, target, 'costume', costume.name);
    const commit = vmGuard(guardTarget, commitGuard);
    commit();
    rememberAsset(target, 'costume', index);
    // The VM's own deletion (current-costume index, skin release, library bookkeeping); remote=true holds its events
    // back so they go out after the commit receipt, like every other mutation here.
    const deleted = target.deleteCostume(index, true, 'agent');
    if (!deleted) throw new FileError('E_CONFLICT', 'Costume could not be deleted; list files again', path);
    commit.committed();
    vm.runtime.emitTargetSimplePropertyChanged?.([[target.originalTargetId, {currentCostume: target.currentCostume}]]);
    vm.runtime.emitTargetCostumeChanged?.(target.originalTargetId, ['delete', deleted.id,
        {libraryId: deleted.libraryId, origin: 'agent'}]);
    vm.runtime.requestTargetsUpdate?.(target);
    vm.runtime.emitProjectChanged?.();
    vm.emitTargetsUpdate?.();
    return referenceWarning('costume', deleted.name, references);
};
const removeSound = (vm: Any, target: Any, sound: Any, path: string, guardTarget: () => void,
    commitGuard?: CommitGuard): RemovalInfo => {
    guardTarget();
    const index = target.getSounds().indexOf(sound);
    if (index < 0) throw new FileError('E_CONFLICT', 'Sound was replaced; list files again', path);
    const references = assetReferences(vm, target, 'sound', sound.name);
    const commit = vmGuard(guardTarget, commitGuard);
    commit();
    rememberAsset(target, 'sound', index);
    const deleted = target.deleteSound(index);
    commit.committed();
    vm.runtime.emitTargetSoundsChanged?.(target.originalTargetId,
        ['delete', deleted.id, {libraryId: deleted.libraryId, origin: 'agent'}]);
    vm.runtime.emitProjectChanged?.();
    vm.emitTargetsUpdate?.();
    return referenceWarning('sound', deleted.name, references);
};

interface PageMutationOptions {commitGuard?: CommitGuard; notify?: boolean; codeFilesChanged?: () => void}
const publishPages = (vm: Any, target: Any, codeFilesChanged?: () => void): void => {
    codeFilesChanged?.();
    vm.runtime.emitProjectChanged?.();
    vm.emitTargetsUpdate?.();
    if (vm.editingTarget === target) vm.emitWorkspaceUpdate?.();
};
const deletePage = (vm: Any, target: Any, pageId: string, options: PageMutationOptions = {}): void => {
    const state = pageState(target, pageId);
    options.commitGuard?.();
    const pages = ensurePages(target);
    // VM deletion helpers emit for each descendant: remove the complete owned raw graph before publishing.
    for (const id of Object.keys(state.blocks)) delete target.blocks._blocks[id];
    target.blocks._scripts = target.blocks._scripts.filter((id: string) => !state.blocks[id]);
    for (const id of Object.keys(state.frames)) delete target.frames._frames[id];
    for (const id of Object.keys(state.comments)) delete target.comments[id];
    for (const [id, owner] of Object.entries(pages.assign)) if (owner === pageId) delete pages.assign[id];
    target.codeFiles = {...pages, files: pages.files.filter((item: Any) => item.id !== pageId)};
    target.blocks.resetCache?.();
    options.commitGuard?.committed();
    if (options.notify !== false) publishPages(vm, target, options.codeFilesChanged);
};

/** 页路径（相对角色目录、去掉 .js、解码过的）：新建 / 改名 / 移动用 */
const pagePathOf = (relative: string): string | null => {
    if (!relative.endsWith('.js')) return null;
    let decoded: string;
    try { decoded = relative.slice(0, -3).split('/').map(decodeURIComponent).join('/'); } catch { return null; }
    const parts = decoded.split('/');
    if (parts.some(part => !part.trim() || part === '.' || part === '..' || /[\\\x00-\x1f]/.test(part)) ||
        decoded.length > 200) return null;
    return decoded;
};

const renamePage = (vm: Any, target: Any, pageId: string, path: string,
    options: PageMutationOptions = {}): void => {
    const pages = pagesOf(target);
    if (pages.files.some((item: Any) => item.path === path && item.id !== pageId)) {
        throw new FileError('E_CONFLICT', `Page already exists: ${path}`);
    }
    const folders = new Set<string>(foldersOf(target));
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
    options.commitGuard?.();
    target.sprite.folders = [...folders];
    target.codeFiles = {...pages,
        files: pages.files.map((item: Any) => item.id === pageId ? {...item, path} : item)};
    options.commitGuard?.committed();
    if (options.notify !== false) publishPages(vm, target, options.codeFilesChanged);
};

/** 新建一个空积木页（文件夹不存在就一并建上），返回页 id */
const createPage = (vm: Any, target: Any, path: string, emit = true): string => {
    const pages = ensurePages(target);
    if (pages.files.some((item: Any) => item.path === path)) {
        throw new FileError('E_CONFLICT', `Page already exists: ${path}`);
    }
    const id = `page-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const folders = new Set<string>(foldersOf(target));
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
    target.sprite.folders = [...folders];
    target.codeFiles = {...pages,
        files: [...pages.files, {id, path, order: pages.files.reduce((max: number, item: Any) => Math.max(max, item.order + 1), 0)}]};
    if (emit) {vm.runtime.emitProjectChanged?.(); vm.emitTargetsUpdate?.();}
    return id;
};

export const pageState = (target: Any, fileId: string): {
    blocks: BlockTable; comments: CommentTable; frames: FrameTable; roots: string[]
} => {
    const pages = pagesOf(target);
    const first = pages.files.slice().sort((a: Any, b: Any) => a.order - b.order)[0].id;
    const all: BlockTable = target.blocks._blocks;
    const roots = Object.values(all).filter(block => block.topLevel && !block.shadow &&
        (pages.assign[block.id] ?? first) === fileId).map(block => block.id);
    const blocks: BlockTable = {};
    const pending: Array<string | null> = [...roots];
    while (pending.length) {
        const id = pending.pop();
        if (!id || !all[id] || blocks[id]) continue;
        const block = all[id];
        blocks[id] = block;
        pending.push(block.next ?? null);
        for (const input of Object.values(block.inputs ?? {})) pending.push(input.block, input.shadow);
    }
    const comments: CommentTable = Object.fromEntries(Object.entries(target.comments ?? {}).filter(([, note]) =>
        (note as Any).blockId ? !!blocks[(note as Any).blockId] : (pages.assign[(note as Any).id] ?? first) === fileId
    )) as CommentTable;
    const frames: FrameTable = Object.fromEntries(Object.entries(target.frames?._frames ?? {}).filter(([id, frame]) =>
        (pages.assign[id] ?? (frame as Any).blocks?.map((root: string) => pages.assign[root]).find(Boolean) ?? first) === fileId
    )) as FrameTable;
    return {blocks, comments, frames, roots};
};

/*
 * 写进 VM 之后，编辑器把这一页交给积木库（Blockly.Xml.domToWorkspace）画出来。积木库对变量字段有一条硬规则：
 * 字段上写的类型（variabletype，缺省当普通变量）必须和它指向的那个变量的类型一样，否则整页装载抛
 * 「Serialized variable type … had type …」。检查和写入都过这一关（同一个函数），检查通过的写入就不会在这里失败。
 * 指向的变量不存在不算错：积木库会按名字、类型补一个，不抛（新引用的变量编译器已经报过 E_UNKNOWN_VAR）。
 */
const VARIABLE_FIELD_TYPE: Record<string, string> = {VARIABLE: '', LIST: 'list', BROADCAST_OPTION: 'broadcast_msg'};
type FieldProblem = {code: string; message: string; line: number; column: number; severity: 'error'; path: string};
export const checkVariableFields = (blocks: BlockTable, owners: Any[], created: Array<{id: string; type: string}>,
    createdBroadcasts: string[], path: string): FieldProblem[] => {
    const known = new Map<string, string>();
    for (const owner of owners) {
        for (const [id, item] of Object.entries(owner?.variables ?? {})) known.set(id, String((item as Any).type ?? ''));
    }
    for (const item of created) known.set(item.id, item.type);
    for (const id of createdBroadcasts) known.set(id, 'broadcast_msg');
    const problems: FieldProblem[] = [];
    for (const block of Object.values(blocks) as Any[]) {
        for (const field of Object.values(block.fields ?? {}) as Any[]) {
            if (!field || typeof field.id !== 'string' ||
                !(field.name in VARIABLE_FIELD_TYPE || typeof field.variableType === 'string')) continue;
            // 积木库按字段上写的类型比；没写就是普通变量
            const declared = typeof field.variableType === 'string' ? field.variableType : '';
            const actual = known.get(field.id);
            const where = `${block.opcode} ${field.name} "${field.value}"`;
            if (actual !== undefined && actual !== declared) {
                problems.push({code: 'E_VAR_TYPE', message: `${where} is marked as ${declared || 'variable'} but ` +
                    `${field.id} is a ${actual || 'variable'}; the editor would refuse to load this page`,
                line: 1, column: 1, severity: 'error', path});
            }
        }
    }
    return problems;
};

/** sprite.json 里只读的场景信息：scene 是所在场景名（跨场景角色为 null 并带 shared: true），scenes 是所属场景 id 列表（跨场景角色可能是 '*'）。 */
const sceneInfoOf = (vm: Any, target: Any): Record<string, unknown> => {
    const manager = vm.runtime.scenes;
    if (!manager?.sceneOf) return {};
    if (manager.isSharedTarget?.(target)) return {scene: null, shared: true, scenes: manager.sceneSetOf(target)};
    const scene = manager.sceneOf(target);
    return scene ? {scene: scene.name, scenes: [scene.id]} : {};
};

/**
 * gandiScene 场景菜单用的场景表（id / 名字，含卸载、休眠、后台的所有场景）：编译把场景名解析成 id，
 * 打印把 id 写成场景名。取不到（旧 VM、没有场景管理器）或还没有场景时不传，DSL 保持原样存取。
 */
export const sceneMenusOf = (vm: Any): {scenes: Array<{id: string; name: string}>} | undefined => {
    try {
        const list: Any[] = vm.getScenes?.() ?? [];
        return list.length ? {scenes: list.map(scene => ({id: String(scene.id), name: String(scene.name)}))} : undefined;
    } catch { return undefined; }
};

/*
 * 这一页的场景菜单积木引用到的场景（id → 当前名字）。页面里存的是 id、读出来的文本写的是名字：场景在读和写之间改名，
 * 文本里的名字就指不回原来的场景。把这张表并进含场景菜单的页的修订号，改名就让旧修订号写回变成 E_CONFLICT，而不是静默改指。
 * 没引用场景的页返回空，修订号不变。
 */
export const sceneNamesOnPage = (vm: Any, blocks: BlockTable): Array<[string, string]> => {
    const ids = new Set<string>();
    for (const block of Object.values(blocks)) {
        if (!isSceneMenuOpcode(block.opcode)) continue;
        for (const field of Object.values(block.fields ?? {}) as Any[]) ids.add(String(field?.value));
    }
    if (!ids.size) return [];
    return (sceneMenusOf(vm)?.scenes ?? []).filter(scene => ids.has(scene.id)).map(scene => [scene.id, scene.name] as [string, string])
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
};

const variables = (target: Any): Record<string, VariableBinding> => {
    const result: Record<string, VariableBinding> = {};
    for (const [id, item] of Object.entries(target?.variables ?? {})) {
        if ((item as Any).type !== '' && (item as Any).type !== 'list') continue;
        const name = String((item as Any).name);
        const entry = {id, type: (item as Any).type === 'list' ? 'list' : 'variable'} as const;
        const prior = result[name];
        result[name] = prior ? [...(Array.isArray(prior) ? prior : [prior as typeof entry]), entry] : entry;
    }
    return result;
};

/** Source adapter uses the same VM entities as the editor; no filesystem access. */
/**
 * 含缺扩展积木的页只能读（降级预览不带 mutation、菜单影子、布尔槽空位这些隐藏结构，改了写回会悄悄改动积木），
 * 所以任何会编译落盘的写入（write_file / edit_file / apply_patch / transaction / 沙箱脚本）在这里统一拒绝。
 * 扩展装上就没有降级，写入照常。
 */
export const degradedWriteError = (needs: Map<string, string[]>, path: string): FileError => {
    const ids = [...needs.keys()];
    return new FileError('E_DEGRADED_WRITE',
        `This page contains blocks from extensions that are not installed (${ids.join(', ')}), so it was read as a read-only preview; ` +
        'writing it back would silently change those blocks. Install the missing extensions first, then read the file again and edit that.',
        path, {missingExtensions: ids, blocks: Object.fromEntries(needs),
            fix: `Install: ${ids.map(id => `add_extension({extensionId: "${id}"})`).join('; ')} (CLI: gandi install <id>), then read_file this page again and edit it`});
};
export const vmProjectSources = (vm: Any, options: VmProjectOptions = {}): FileSource[] => {
    const codec = options.codec ?? browserMediaCodec;
    const knownIds = (): string[] => [...vmExtensionIds(vm), ...(options.knownExtensionIds?.() ?? [])];
    const sources: FileSource[] = [];
    const guard = (): void => assertOptions(options);
    const scenes: Any[] = vm.getScenes?.() ?? [];
    const items = scenes.length ? scenes : [{id: 'default', name: 'Scene', targets:
        vm.runtime.targets.filter((target: Any) => target.isOriginal).map((target: Any) => ({
            id: target.id, name: target.getName(), isStage: target.isStage
        }))}];
    sources.push({id: 'project:overview', path: '/README.md', kind: 'overview', get: () =>
        ['# Current Gandi 3 project', '',
            ...items.flatMap((scene: Any) => [`## ${scene.name}`, ...scene.targets.map((target: Any) =>
                `- ${target.isStage ? 'Stage' : 'Sprite'}: ${target.name} (${target.id})`)]), '',
            'Use file IDs for edits. Read a file first, then pass its rev as baseRev. Binary content is base64.',
            'Scenes: list_scenes shows every scene (state, entry, sprites); each scene has a scene.json (name, order, entry); scene_edit creates, renames, moves sprites between scenes; cross-scene sprites live under /全局~shared. Write files in any loaded scene without switching the editor.', // @i18n-ignore virtual path
            'Before substantial work query get_guide development, recommended-extensions, organization and layout. Prefer native engine capabilities; organize focused block pages/folders, named frames, persistent comments and readable two-dimensional layout.',
            'Automation scripts live under /自动化/scripts/<name>.js (create with baseRev null); run them with run_sandbox_js. See get_guide topic scripts.', // @i18n-ignore virtual path
            'apply_patch changes several files at once; nothing is written unless every file validates.',
            'Create SVG costumes and sound2 score JSON under a target costume/sound directory with baseRev null.',
            'Existing sound score views contain {assetId, score}; preserve assetId when editing. New scores accept a raw Score JSON.',
            'Create variables with DSL declarations (stage.variable, sprite.list, broadcast) during write, or read/merge variables.json. check is readonly; existing declarations never reset running values. See get_guide variables.', ''].join('\n')});
    sources.push({id: 'docs:blocks', path: '/docs/积木写法.md', kind: 'guide', // @i18n-ignore virtual path
        get: () => ['# Block DSL', '', ...(['syntax', 'variables', 'procedures', 'frames', 'diagnostics'] as const)
            .flatMap(topic => [`## ${topic}`, getDslGuide(topic), ''])].join('\n')});
    sources.push({id: 'docs:development', path: '/docs/Project development.md', kind: 'guide', // @i18n-ignore agent guide path
        get: () => ['# Project development', '', ...(['development', 'recommended-extensions', 'organization', 'layout', 'project-settings'] as const)
            .flatMap(topic => [`## ${topic}`, getDslGuide(topic), ''])].join('\n')});
    sources.push({id: 'docs:score', path: '/docs/声音乐谱.md', kind: 'guide', // @i18n-ignore virtual path
        get: () => ['# sound2 score', '',
            'Create /声音/<name>.score.json with baseRev: null and a Score JSON object. Existing score files contain', // @i18n-ignore virtual path
            '{assetId, score}; keep assetId unchanged and write with the rev from read_file.',
            'Note.start is relative to its region; Region.at and length are in beats. Pitch is MIDI 0–127.',
            'The editor keeps the score in a gsco chunk inside a rendered WAV. Maximum render duration: 5 minutes.',
            '', '## Loudness',
            'General MIDI instruments render quietly: a piano at velocity 127 with the track fader at 1 peaks around 0.1,',
            'most instruments 0.2-0.35, drums about 0.45. The editor plays them the same way; it is not an export error.',
            'Writing a score returns levels: {peak, rms}; quiet: true with suggestedMasterVolume when the peak is under 0.3.',
            'Wrap the score as {"score": {...}, "normalize": true} (new files) or {"assetId", "score", "normalize": true}',
            '(existing ones) to set master.volume so the peak lands near 0.8. master.volume may go above 1 (it is squared,',
            'like the mixer fader) and is saved in the score, so the editor renders it at the same loudness. Velocity is',
            '0-127; track volume 0-1. Use view on the sound to check describes.peak.',
            '', '## Example', '```json', JSON.stringify({bpm: 120, tempoMap: [],
                meter: [{bar: 0, num: 4, den: 4}], key: [{bar: 0, tonic: 0, mode: 'major'}],
                swing: 0, loop: null, tracks: [{id: 'piano', name: 'Piano',
                    instrument: {type: 'gm', program: 0}, volume: 0.8, pan: 0, mute: false,
                    solo: false, effects: [], colour: 0, regions: [{id: 'phrase', at: 0,
                        length: 4, notes: [{id: 'c4', start: 0, length: 1, pitch: 60, velocity: 100},
                            {id: 'e4', start: 1, length: 1, pitch: 64, velocity: 100},
                            {id: 'g4', start: 2, length: 2, pitch: 67, velocity: 100}]}]}]}, null, 2),
            '```', ''].join('\n')});
    sources.push({id: 'project:library', path: '/资源库/index.json', kind: 'library', // @i18n-ignore virtual path
        get: () => JSON.stringify(vm.runtime.library?.list?.() ?? [], null, 2) + '\n'});
    // 每个场景一个 scene.json（卸载的场景也有：里面写着它是 unloaded，内容文件要先加载才进文件树）
    if (scenes.length) sources.push(...sceneSources(vm, scenes, guard));
    const seen = new Set<string>();
    /*
     * 跨场景角色（sceneSet，VM 里 sceneId '*'）不在任何场景的 targets 里，住在伪场景目录 /全局~shared 下，
     * 文件和普通角色一样可读可写。它没有自己的舞台：积木页的变量与舞台上下文取入口场景的舞台。
     */
    const sharedTargets: Any[] = vm.runtime.scenes?.sharedTargets?.() ?? [];
    const entryStage = vm.runtime.scenes?.entryStage?.();
    const loopScenes: Any[] = sharedTargets.length ? [...items, {...SHARED_SCENE, targets: [
        ...(entryStage ? [{id: entryStage.id, name: entryStage.getName(), isStage: true}] : []),
        ...sharedTargets.map((item: Any) => ({id: item.id, name: item.getName(), isStage: false}))]}] : items;
    for (const scene of loopScenes) {
        for (const info of scene.targets ?? []) {
            if (seen.has(info.id)) continue;
            const target = vm.runtime.scenes?.getTargetInAnyScene?.(info.id) ?? vm.runtime.getTargetById(info.id);
            if (!target) continue; // Unloaded scenes have a summary, but no editable target yet.
            const guardTarget = (): void => {
                guard();
                const active = vm.runtime.scenes?.getTargetInAnyScene?.(target.id) ?? vm.runtime.getTargetById(target.id);
                if (active !== target) throw new FileError('E_CONFLICT', 'Project target was replaced; list files again');
            };
            seen.add(info.id);
            const prefix = targetDirectory(scene, target);
            const checkReadTarget = (): void => {
                options.context?.assertCurrent(); options.assertCurrent?.();
                if (currentTarget(vm, target.id) !== target)
                    throw new FileError('E_CONFLICT', 'Project target was replaced; list files again');
            };
            /*
             * 这个角色所在场景的舞台：编译、打印、检查都只认它。找不到就报错，不悄悄换成入口场景的舞台
             * （换了的话变量、广播都按另一个场景解析，写回会改指）。跨场景角色的伪场景里带着入口场景的舞台。
             */
            const checkStage = (): Any => {
                const stageInfo = (scene.targets ?? []).find((item: Any) => item.isStage);
                const stage = target.isStage ? target : stageInfo && currentTarget(vm, stageInfo.id);
                if (!stage) throw new FileError('E_STAGE_CONTEXT', `The stage of scene ${JSON.stringify(scene.name)} is unavailable for ` +
                    `${JSON.stringify(typeof target.getName === 'function' ? target.getName() : target.id)}; load that scene first`,
                prefix, {sprite: target.id, scene: scene.name});
                return stage;
            };
            const checkContext = (path: string, stage: Any, page: 'existing' | 'prospective') =>
                ({path, targetId: target.id as string, targetPath: prefix, stageId: stage.id as string,
                    page, schema: 'core-and-installed' as const});
            const pages = pagesOf(target);
            for (const file of pages.files) {
                const id = `blocks:${target.id}:${file.id}`;
                const path = `${prefix}/${(file.path || 'main').split('/').map(segment).join('/')}.js`;
                const compilePage = (input: string) => {
                    const before = pageState(target, file.id);
                    const stage = checkStage();
                    // 读到的是折叠版：占位换回列表现值再编译；换不回的拒绝（不当空列表）
                    const folded = expandFolded(input, target, stage);
                    const value = folded.text;
                    if (folded.unresolved.length) return {before, stage, value,
                        result: rejectedCompile(foldDiagnostics(folded.unresolved, path))};
                    const result = compileDsl(value, {baseBlocks: before.blocks,
                        // 和编辑器一样：只有模块能新定义全局积木
                        globalAllowed: !!target.isModule,
                        procedureBlocks: procedureContext(target, allTargets(vm)), baseComments: before.comments,
                        baseFrames: before.frames, schema: options.schema?.(), path, sceneMenus: sceneMenusOf(vm),
                        variables: {self: target === stage ? {} : variables(target), stage: variables(stage)},
                        broadcasts: Object.fromEntries(Object.entries(stage?.variables ?? {}).filter(([, item]) =>
                            (item as Any).type === 'broadcast_msg').map(([key, item]) => [(item as Any).name, key]))});
                    // 编辑器装这一页时积木库会做的那道变量类型检查（检查和写入同一条路）
                    if (result.blocks && !result.diagnostics.length) {
                        result.diagnostics.push(...checkVariableFields(result.blocks, [target, stage],
                            result.createdVariables, Object.values(result.createdBroadcasts), path));
                    }
                    return {before, stage, result, value};
                };
                /*
                 * 编译回执里不阻断的部分：警告、提示，以及「规范化后的文本是否和输入一致」
                 * （不一致说明有字面量 / 写法被改了，AI 应该读回确认）。
                 */
                const compileReceipt = (value: string, stage: Any, result: ReturnType<typeof compileDsl>) => {
                    let normalizedEqualsInput: boolean | undefined;
                    let firstDifference: {line: number; input: string; normalized: string} | undefined;
                    if (result.blocks && !result.diagnostics.length) {
                        try {
                            const declared = (owner: Any, scope: 'stage' | 'sprite') => [
                                ...Object.entries(owner?.variables ?? {}).map(([key, variable]) => ({
                                    id: key, name: (variable as Any).name, type: (variable as Any).type,
                                    value: (variable as Any).value})),
                                ...result.createdVariables.filter(entry => entry.scope === scope).map(entry => ({
                                    id: entry.id, name: entry.name, type: entry.type, value: entry.value}))];
                            const printed = printDsl(result.blocks, false, result.comments ?? {}, result.frames ?? {},
                                options.schema?.(), {stage: declared(stage, 'stage'),
                                    sprite: target === stage ? [] : declared(target, 'sprite')},
                                {sceneMenus: sceneMenusOf(vm), procedures: target.blocks._blocks});
                            const compared = compareNormalized(value, printed);
                            normalizedEqualsInput = compared.equal;
                            firstDifference = compared.firstDifference;
                        } catch { /* 打印不出来就不报这个字段 */ }
                    }
                    return {warnings: result.warnings, notes: result.notes,
                        ...(normalizedEqualsInput === undefined ? {} : {normalizedEqualsInput}),
                        ...(firstDifference ? {firstDifference} : {})};
                };
                /*
                 * 读：fold 为真时大列表声明折叠成占位；装不上的扩展积木退回只读预览（withRawSpecs），页照样读得出来。
                 * 积木表本身坏了（同一块被两处引用）或操作码写不成 分类.名字 的，仍然报 E_UNKNOWN_BLOCK。
                 */
                const printPage = (fold: boolean): string => {
                    const state = pageState(target, file.id);
                    const stage = checkStage();
                    const declared = (owner: Any) => Object.entries(owner?.variables ?? {}).map(([id, variable]) => ({
                        id, name: (variable as Any).name, type: (variable as Any).type,
                        value: (variable as Any).value
                    }));
                    const print = (schema: Schema | undefined, preview = false) => printDsl(state.blocks, false, state.comments, state.frames, schema,
                        {stage: declared(stage), sprite: target === stage ? [] : declared(target)},
                        {...(fold ? {foldLists: DEFAULT_FOLD_LIMITS} : {}), sceneMenus: sceneMenusOf(vm),
                            // 这个角色别的页上的自制积木定义：布尔槽里的调用返回的是不是布尔值，要看定义（见 printer 的 Boolean(...)）
                            procedures: target.blocks._blocks,
                            // 缺扩展页的只读预览统一写块式：一半糖一半块式前后不一致
                            ...(preview ? {sugar: false} : {})});
                    try {
                        return print(options.schema?.());
                    } catch (error) {
                        // 有积木 schema 里没有（扩展没装上）：先退回只读预览；预览也打不出来才报错
                        if (error instanceof DslPrintError) {
                            if (!error.shared.length) {
                                try { return print(withRawSpecs(options.schema?.(), state.blocks, knownIds()), true); } catch { /* 报原来的错 */ }
                            }
                            throw new FileError('E_UNKNOWN_BLOCK', error.message, path, {
                                missing: error.missing, shared: error.shared,
                                fix: 'Install the listed extensions with add_extension, then read the file again'
                            });
                        }
                        throw error;
                    }
                };
                sources.push({id, path, kind: 'blocks',
                    takeOutcome: () => takeDslReceipt(id),
                    get: () => printPage(true),
                    getFull: () => printPage(false),
                    extensionNeeds: () => missingExtensionBlocks(pageState(target, file.id).blocks, options.schema?.(), knownIds()),
                    // list() before the page was ever read: ~40 bytes of DSL per block instead of printing the whole page
                    estimate: () => ({size: 40 * Object.keys(pageState(target, file.id).blocks).length + 16, binary: false}),
                    revisionParts: () => {
                        const shared = projectShared(vm, options.schema);
                        const pageGraph = pageState(target, file.id);
                        const sceneNames = sceneNamesOnPage(vm, pageGraph.blocks);
                        return {identity: identity(target), pageGraph,
                            pageMetadata: pagesOf(target).files.find((item: Any) => item.id === file.id),
                            sharedVariables: shared.variables, procedures: shared.procedures, schema: shared.schema,
                            ...(sceneNames.length ? {sceneNames} : {})};
                    },
                    stamp: () => {
                        const state = pageState(target, file.id);
                        const metadata = pagesOf(target).files.find((item: Any) => item.id === file.id);
                        const shared = projectShared(vm, options.schema);
                        return JSON.stringify([identity(target), metadata, state,
                            Object.entries(pagesOf(target).assign).filter(([, owner]) => owner === file.id),
                            target.blocks._scripts.filter((id: string) => !!state.blocks[id]),
                            shared.variables, shared.procedures, shared.schema, sceneNamesOnPage(vm, state.blocks)]);
                    },
                    check: value => {
                        checkReadTarget();
                        const stage = checkStage();
                        const degraded = missingExtensionBlocks(pageState(target, file.id).blocks, options.schema?.(), knownIds());
                        if (degraded.size) {
                            const error = degradedWriteError(degraded, path);
                            return {valid: false, diagnostics: [{path, code: error.code, message: error.message, line: 1, column: 1,
                                severity: 'error' as const, fix: (error.details as {fix: string}).fix}],
                                warnings: [], notes: [], context: checkContext(path, stage, 'existing')};
                        }
                        const {result, value: expanded} = compilePage(value);
                        checkReadTarget();
                        return {valid: !!result.blocks && !result.diagnostics.length, diagnostics: result.diagnostics,
                            ...compileReceipt(expanded, stage, result), context: checkContext(path, stage, 'existing')};
                    },
                    /*
                     * 按轮撤销：存这一页的原始积木（含 id、被盖住的输入框值、注释、框）和作品里已有的
                     * 变量、广播；放回时整页换回去。按 DSL 文本写回做不到这一点（id 会重新生成）。
                     */
                    snapshot: () => {
                        const state = pageState(target, file.id);
                        const stage = vm.runtime.getStageForTarget?.(target) ?? vm.runtime.getTargetForStage();
                        return JSON.parse(JSON.stringify({blocks: state.blocks, comments: state.comments,
                            frames: state.frames,
                            scripts: target.blocks._scripts.filter((id: string) => !!state.blocks[id]),
                            assign: Object.fromEntries(Object.entries(pagesOf(target).assign)
                                .filter(([, owner]) => owner === file.id)),
                            targetVariables: Object.keys(target.variables ?? {}),
                            stageVariables: Object.keys(stage?.variables ?? {}),
                            owned: allTargets(vm).flatMap(owner => [...(ownedVariables.get(owner)?.keys() ?? [])]
                                .map(id => `${identity(owner)}:${id}`))}));
                    },
                    restore: (saved: unknown, commitGuard) => {
                        guardTarget();
                        const snap = saved as {blocks: BlockTable; comments: CommentTable; frames: FrameTable;
                            scripts: string[]; assign: Record<string, string>;
                            targetVariables: string[]; stageVariables: string[]; owned?: string[]};
                        const now = pageState(target, file.id);
                        commitGuard?.();
                        const livePages = ensurePages(target);
                        for (const id of Object.keys(now.blocks)) delete target.blocks._blocks[id];
                        for (const [id, block] of Object.entries(snap.blocks)) target.blocks._blocks[id] = block;
                        target.blocks._scripts = [...target.blocks._scripts.filter((id: string) => !now.blocks[id]),
                            ...snap.scripts];
                        for (const id of Object.keys(now.comments)) delete target.comments[id];
                        // 快照是 JSON：放回时重建成 VM 的 Comment 实例（工作区装页要调 toXML）
                        for (const note of Object.values(snap.comments) as Any[]) {
                            target.createComment(note.id, note.blockId ?? null, note.text ?? '', note.x ?? 0,
                                note.y ?? 0, note.width ?? 200, note.height ?? 200, !!note.minimized, true);
                        }
                        for (const id of Object.keys(now.frames)) delete target.frames._frames[id];
                        Object.assign(target.frames._frames, snap.frames);
                        for (const [id, owner] of Object.entries(livePages.assign)) {
                            if (owner === file.id) delete livePages.assign[id];
                        }
                        Object.assign(livePages.assign, snap.assign);
                        // 这一轮新建的变量、广播：没有积木再用就删掉（别的页还在用的留着）
                        const stage = vm.runtime.getStageForTarget?.(target) ?? vm.runtime.getTargetForStage();
                        const inUse = new Set<string>();
                        for (const owner of vm.runtime.scenes?.allOriginalTargets?.() ?? vm.runtime.targets) {
                            for (const block of Object.values(owner.blocks._blocks as BlockTable)) {
                                for (const field of Object.values(block.fields ?? {}) as Any[]) {
                                    if (field?.id) inUse.add(field.id);
                                }
                            }
                        }
                        const owners: Array<[Any, string[]]> = [[target, snap.targetVariables], [stage, snap.stageVariables]];
                        for (const [owner, kept] of owners) {
                            for (const [id, created] of ownedVariables.get(owner) ?? []) {
                                const variable = owner.variables[id];
                                if (created.source !== `blocks:${target.id}:${file.id}` || kept.includes(id) ||
                                    snap.owned?.includes(`${identity(owner)}:${id}`) || inUse.has(id) ||
                                    variable !== created.variable || JSON.stringify(rawVariable(variable)) !== created.state) continue;
                                if (vm.runtime.scenes?.isVariableUsedByUnloaded?.(id)) continue;
                                owner.deleteVariable(id, true);
                                ownedVariables.get(owner)!.delete(id);
                                alignVariables(vm, owner, id, 'delete');
                            }
                        }
                        target.blocks.resetCache();
                        commitGuard?.committed();
                        options.codeFilesChanged?.();
                        target.blocks.emitProjectChanged();
                        vm.runtime.emitTargetBlocksChanged?.(target.id, ['update', Object.fromEntries(
                            [...Object.keys(now.blocks), ...Object.keys(snap.blocks)].map(id => [id, {}]))]);
                        vm.runtime.emitTargetCommentsChanged?.(target.id, ['update', snap.comments]);
                        vm.runtime.emitTargetFramesChanged?.(target.id, ['update', snap.frames]);
                        // 工作区按 VM 重建（和装作品时一样），编辑器里看到的就是撤销后的样子
                        if (vm.editingTarget === target) vm.emitWorkspaceUpdate?.();
                        vm.emitTargetsUpdate?.();
                    },
                    put: (value, commitGuard) => {
                        guardTarget();
                        if (typeof value !== 'string') throw new FileError('E_ENCODING', 'DSL must be text');
                        const degraded = missingExtensionBlocks(pageState(target, file.id).blocks, options.schema?.(), knownIds());
                        if (degraded.size) throw degradedWriteError(degraded, path);
                        const {before, stage, result, value: expanded} = compilePage(value);
                        if (!result.blocks || result.diagnostics.length) throw new FileError('E_DSL',
                            'DSL validation failed', path, result.diagnostics);
                        // 警告 / 提示 / 规范化是否一致：写入工具取走后附在回执里（和乐谱电平同一套办法）
                        const receipt = compileReceipt(expanded, stage, result);
                        const oldBlocks = {...target.blocks._blocks};
                        const oldScripts = target.blocks._scripts.slice();
                        const oldComments = {...target.comments};
                        const oldFrames = {...target.frames._frames};
                        const livePages = pagesOf(target);
                        const oldAssign = {...livePages.assign};
                        const oldPages = target.codeFiles;
                        let committed = false;
                        const createdBroadcasts: string[] = [];
                        const createdVariables: Array<{owner: Any; id: string}> = [];
                        guardTarget();
                        commitGuard?.();
                        try {
                            for (const entry of result.createdVariables) {
                                const owner = entry.scope === 'stage' ? stage : target;
                                if (!owner) throw new FileError('E_DSL', 'Scene stage is unavailable');
                                owner.createVariable(entry.id, entry.name, entry.type, false, true);
                                createdVariables.push({owner, id: entry.id});
                                if (entry.value !== null) owner.variables[entry.id].value = entry.value;
                                rememberVariable(owner, entry.id, id);
                                alignVariables(vm, owner, entry.id, 'add');
                            }
                            for (const [name, broadcastId] of Object.entries(result.createdBroadcasts)) {
                                if (!stage) throw new FileError('E_DSL', 'Scene stage is unavailable');
                                stage.createVariable(broadcastId, name, 'broadcast_msg', false, true);
                                createdBroadcasts.push(broadcastId);
                                rememberVariable(stage, broadcastId, id);
                                alignVariables(vm, stage, broadcastId, 'add');
                            }
                            const nextBlocks = result.blocks;
                            const removed = Object.keys(before.blocks).filter(id => !nextBlocks[id]);
                            const changed = Object.values(nextBlocks).filter(block =>
                                JSON.stringify(before.blocks[block.id]) !== JSON.stringify(block));
                            for (const id of removed) delete target.blocks._blocks[id];
                            for (const block of changed) target.blocks._blocks[block.id] = block;
                            const scripts = target.blocks._scripts;
                            target.blocks._scripts = scripts.filter((id: string) =>
                                target.blocks._blocks[id]?.topLevel);
                            for (const block of changed) {
                                if (block.topLevel && !target.blocks._scripts.includes(block.id))
                                    target.blocks._scripts.push(block.id);
                            }
                            if (removed.length || changed.length) {
                                target.blocks.resetCache();
                                // Publish only after the complete page transaction is committed.
                            }
                            const nextComments = result.comments ?? {};
                            for (const id of Object.keys(before.comments)) {
                                if (!nextComments[id]) delete target.comments[id];
                            }
                            for (const note of Object.values(nextComments)) {
                                if (JSON.stringify(before.comments[note.id]) === JSON.stringify(note)) continue;
                                /*
                                 * 要是 VM 的 Comment 实例：工作区装页、存 sb3 都调它的 toXML / 按它的字段序列化，
                                 * 普通对象放进去，打开这一页就抛「toXML is not a function」。
                                 */
                                delete target.comments[note.id];
                                target.createComment(note.id, note.blockId ?? null, note.text ?? '', note.x ?? 0,
                                    note.y ?? 0, note.width ?? 200, note.height ?? 200, !!note.minimized, true);
                            }
                            const nextFrames = result.frames ?? {};
                            for (const id of Object.keys(before.frames)) {
                                if (!nextFrames[id]) delete target.frames._frames[id];
                            }
                            for (const frame of Object.values(nextFrames)) {
                                if (JSON.stringify(before.frames[frame.id]) !== JSON.stringify(frame))
                                    target.frames._frames[frame.id] = frame;
                            }
                            for (const id of before.roots) {
                                if (!nextBlocks[id]?.topLevel) delete livePages.assign[id];
                            }
                            for (const id of Object.keys(before.frames)) {
                                if (!nextFrames[id]) delete livePages.assign[id];
                            }
                            for (const block of Object.values(nextBlocks)) {
                                if (block.topLevel && !block.shadow) livePages.assign[block.id] = file.id;
                            }
                            for (const frame of Object.values(nextFrames)) livePages.assign[frame.id] = file.id;
                            if (!target.codeFiles?.files?.length) target.codeFiles = livePages;
                            committed = true;
                            // 只在提交成功后留回执：提交守卫抛错时没人会来取，留着就是漏一条
                            dslReceipts.set(id, receipt);
                            commitGuard?.committed();
                            options.codeFilesChanged?.();
                            for (const entry of createdVariables) vm.runtime.emitTargetVariablesChanged?.(
                                entry.owner.originalTargetId ?? entry.owner.id, [entry.id, entry.owner.variables[entry.id].type,
                                    'add', {...entry.owner.variables[entry.id]}]);
                            for (const broadcastId of createdBroadcasts) vm.runtime.emitTargetVariablesChanged?.(
                                stage.originalTargetId ?? stage.id, [broadcastId, 'broadcast_msg', 'add', {...stage.variables[broadcastId]}]);
                            if (removed.length || changed.length) target.blocks.emitProjectChanged();
                            const touched = [...new Set([...removed, ...changed.map(block => block.id)])];
                            if (touched.length) {
                                vm.runtime.emitTargetBlocksChanged(target.id, ['update', Object.fromEntries(
                                    touched.map(id => [id, {}]))]);
                                const newRoots = changed.filter(block => block.topLevel && !before.blocks[block.id]);
                                if (newRoots.length) vm.runtime.emitTargetBlocksChanged(target.id, ['add', newRoots]);
                            }
                            if (JSON.stringify(before.comments) !== JSON.stringify(nextComments))
                                vm.runtime.emitTargetCommentsChanged(target.id, ['update', nextComments]);
                            if (JSON.stringify(before.frames) !== JSON.stringify(nextFrames))
                                vm.runtime.emitTargetFramesChanged(target.id, ['update', nextFrames]);
                            vm.emitTargetsUpdate?.();
                        } catch (error) {
                            if (committed) throw error;
                            target.blocks._blocks = oldBlocks;
                            target.blocks._scripts = oldScripts;
                            target.blocks.resetCache();
                            target.comments = oldComments;
                            target.frames._frames = oldFrames;
                            livePages.assign = oldAssign;
                            target.codeFiles = oldPages;
                            for (const id of createdBroadcasts) {
                                delete stage.variables[id]; ownedVariables.get(stage)?.delete(id);
                                alignVariables(vm, stage, id, 'delete');
                            }
                            for (const entry of createdVariables) {
                                delete entry.owner.variables[entry.id]; ownedVariables.get(entry.owner)?.delete(entry.id);
                                alignVariables(vm, entry.owner, entry.id, 'delete');
                            }
                            throw error;
                        }
                    },
                    /*
                     * 删一页连里面的脚本、这页上的注释和代码框一起删（和编辑器里删积木页一样）。
                     * 角色自己那一页（第一页）删不掉：它就是这个角色。
                     */
                    remove: file.id === rootPageOf(target) ? undefined : commitGuard => {
                        guardTarget();
                        deletePage(vm, target, file.id, {commitGuard: vmGuard(guardTarget, commitGuard),
                            codeFilesChanged: options.codeFilesChanged});
                    },
                    // 改名 / 挪到别的文件夹：只改分页信息，脚本原封不动。只能在这个角色目录里挪
                    move: file.id === rootPageOf(target) ? undefined : (toPath, commitGuard) => {
                        guardTarget();
                        const next = toPath.startsWith(`${prefix}/`) ? pagePathOf(toPath.slice(prefix.length + 1)) : null;
                        if (!next) throw new FileError('E_MOVE', 'A page can only move within its own sprite folder, as <folder>/<name>.js', toPath);
                        renamePage(vm, target, file.id, next, {commitGuard: vmGuard(guardTarget, commitGuard),
                            codeFilesChanged: options.codeFilesChanged});
                        return id;
                    }});
            }
            // 积木页文件夹（空文件夹也列出来：AI 能看到有这个文件夹、往里建页）
            for (const folder of foldersOf(target)) {
                sources.push({id: `folder:${target.id}:${folder}`, path: `${prefix}/${folder.split('/').map(segment).join('/')}/`,
                    kind: 'folder', get: () => '',
                    /*
                     * Only what deleting or moving the folder touches: the page list and the pages under it.
                     * (It used to serialize every block, comment and variable of the target, so editing or deleting
                     * any unrelated page made a later delete of this folder in the same patch fail with E_CONFLICT.)
                     */
                    stamp: () => {
                        const pages = pagesOf(target);
                        const under = (pages.files as Any[]).filter(item => item.path.startsWith(`${folder}/`));
                        return JSON.stringify([identity(target), under,
                            foldersOf(target).filter(item => item === folder || item.startsWith(`${folder}/`)),
                            under.map(item => [item.id, pageState(target, item.id)])]);
                    },
                    move: (toPath, commitGuard) => {
                        guardTarget();
                        const next = toPath.startsWith(`${prefix}/`) && toPath.endsWith('/') ?
                            pagePathOf(`${toPath.slice(prefix.length + 1, -1)}.js`) : null;
                        if (!next) throw new FileError('E_MOVE', 'A folder can only move within its own sprite folder, as <path>/', toPath);
                        const pages = pagesOf(target);
                        if (next === folder || next.startsWith(`${folder}/`)) {
                            throw new FileError('E_MOVE', 'A folder cannot move inside itself', toPath);
                        }
                        const under = (item: string): boolean => item === folder || item.startsWith(`${folder}/`);
                        const swap = (item: string): string => next + item.slice(folder.length);
                        const destinations = new Set(pages.files.filter((item: Any) => item.path.startsWith(`${folder}/`))
                            .map((item: Any) => swap(item.path)));
                        if (pages.files.some((item: Any) => !under(item.path) && destinations.has(item.path))) {
                            throw new FileError('E_MOVE', 'A page already exists at the destination', toPath);
                        }
                        guardTarget();
                        commitGuard?.();
                        // 文件夹清单是造型、声音、积木页共用的：里面的造型 / 声音也跟着挪
                        target.sprite.folders = [...new Set(foldersOf(target).map((item: string) => under(item) ? swap(item) : item))];
                        for (const list of [target.sprite.costumes, target.sprite.sounds] as Any[][]) {
                            for (const item of list) if (item.folder && under(item.folder)) item.folder = swap(item.folder);
                        }
                        target.codeFiles = {...pages,
                            files: pages.files.map((item: Any) => item.path.startsWith(`${folder}/`) ? {...item, path: swap(item.path)} : item)};
                        const id = `folder:${target.id}:${next}`;
                        commitGuard?.committed(id);
                        publishPages(vm, target, options.codeFilesChanged);
                        return id;
                    },
                    remove: commitGuard => {
                        guardTarget();
                        const pages = pagesOf(target);
                        commitGuard?.();
                        for (const page of pages.files.filter((item: Any) => item.path.startsWith(`${folder}/`))) {
                            deletePage(vm, target, page.id, {notify: false});
                        }
                        ensurePages(target);
                        target.sprite.folders = foldersOf(target)
                            .filter((item: string) => item !== folder && !item.startsWith(`${folder}/`));
                        commitGuard?.committed();
                        publishPages(vm, target, options.codeFilesChanged);
                    }});
            }
            sources.push({id: `variables:${target.id}`, path: `${prefix}/variables.json`, kind: 'variables',
                revisionParts: () => ({identity: identity(target), variables: variableState(target)}),
                stamp: () => JSON.stringify([identity(target), variableState(target)]),
                get: () => JSON.stringify(Object.fromEntries(Object.entries(target.variables ?? {}).map(([id, item]) =>
                    [id, {id, name: (item as Any).name, type: (item as Any).type,
                        value: (item as Any).value, isCloud: !!(item as Any).isCloud}])), null, 2) + '\n',
                put: (value, commitGuard) => {
                    guardTarget();
                    if (typeof value !== 'string') throw new FileError('E_ENCODING', 'Variables must be JSON text');
                    const invalid = (message: string, field?: string): never => {
                        throw new FileError('E_VARIABLES', message, `${prefix}/variables.json`, {field,
                            expected: 'Object keyed by variable ID; each entry has name, type ("" | "list" | "broadcast_msg"), value, isCloud',
                            example: {'score-id': {id: 'score-id', name: 'score', type: '', value: 0, isCloud: false},
                                'items-id': {id: 'items-id', name: 'items', type: 'list', value: [], isCloud: false}},
                            retry: 'Read and preserve existing entries before adding declarations', guideTopic: 'variables'});
                    };
                    let next: Record<string, Any> = {};
                    try { next = JSON.parse(value); }
                    catch { invalid('Invalid variables JSON'); }
                    if (!next || Array.isArray(next) || typeof next !== 'object')
                        return invalid('Expected an object keyed by variable ID');
                    const current: Record<string, Any> = target.variables;
                    // New declarations, initial values, renames and removals of unused variables. Type and cloud
                    // flag cannot change (delete and declare again); broadcasts are managed by the blocks using them.
                    const removed: string[] = [];
                    const renamed: string[] = [];
                    for (const [id, before] of Object.entries(current)) {
                        const after = next[id];
                        if (!after) {
                            if (!['', 'list'].includes(before.type))
                                throw new FileError('E_VARIABLES', `Cannot remove a ${before.type} entry: ${id}`);
                            const users = variableUsers(vm, target, id, before.name, before.type);
                            if (users.length)
                                throw new FileError('E_VARIABLES', `Cannot remove ${before.name}: still used by blocks in ${users.join(', ')}. ` +
                                    'Delete or edit those blocks first, then remove the variable.', `${prefix}/variables.json`, {id, usedBy: users});
                            removed.push(id);
                            continue;
                        }
                        if (after.type !== before.type || !!after.isCloud !== !!before.isCloud)
                            throw new FileError('E_VARIABLES', `Cannot change type or cloud flag of ${id}; remove it and declare a new variable`);
                        if (after.name !== before.name) {
                            if (typeof after.name !== 'string' || !after.name.trim())
                                throw new FileError('E_VARIABLES', `Invalid name for ${id}`);
                            if (before.isCloud || !['', 'list'].includes(before.type))
                                throw new FileError('E_VARIABLES', `Cannot rename ${before.name} (cloud variables and broadcasts keep their names)`);
                            if (Object.entries(current).some(([other, item]) => other !== id && item.type === before.type && item.name === after.name) ||
                                Object.entries(next).some(([other, item]) => other !== id && item?.type === before.type && item?.name === after.name))
                                throw new FileError('E_VARIABLES', `Duplicate variable name: ${after.name}`);
                            renamed.push(id);
                        }
                    }
                    for (const [id, item] of Object.entries(next)) {
                        if (!id || !item || typeof item !== 'object' || typeof item.name !== 'string' ||
                            !item.name.trim() || !['', 'list', 'broadcast_msg'].includes(item.type) ||
                            (item.type === 'list' ? !Array.isArray(item.value) ||
                                item.value.some((v: unknown) => !['string', 'number', 'boolean'].includes(typeof v)) :
                                !['string', 'number', 'boolean'].includes(typeof item.value)) ||
                            (item.isCloud && !current[id]))
                            invalid(`Invalid variable declaration: ${id}`, id);
                        if (!current[id] && Object.values(current).some(v => v.name === item.name && v.type === item.type))
                            throw new FileError('E_VARIABLES', `Duplicate variable name: ${item.name}`);
                    }
                    guardTarget();
                    commitGuard?.();
                    const added = new Set<string>();
                    for (const [id, item] of Object.entries(next)) {
                        const created = !current[id];
                        if (created) target.createVariable(id, item.name, item.type, false, true);
                        current[id].value = item.value;
                        if (created) {
                            rememberVariable(target, id, `variables:${target.id}`);
                            // 非前台场景的舞台：新变量要落到每个场景的表上（否则下一次同步把它当「已删除」抹掉）
                            alignVariables(vm, target, id, 'add');
                            added.add(id);
                        }
                    }
                    const owners = target.isStage ? allTargets(vm) : [target];
                    for (const id of renamed) {
                        target.renameVariable(id, next[id].name);
                        for (const owner of owners) owner.blocks.updateBlocksAfterVarRename(id, next[id].name);
                        vm.runtime.emitMonitorsChanged?.(['update', id, {name: next[id].name}]);
                    }
                    for (const id of removed) {
                        const gone = current[id];
                        target.deleteVariable(id, true); // remote: no alert, no event (emitted below)
                        if (target.variables[id]) {
                            // VM 自己的「还在用」检查是按名字比的：同名的另一个变量在用时它会一声不吭地不删。
                            // 上面已经按 id 确认过没人用，这里照它删除成功时的那几步做完。
                            delete target.variables[id];
                            vm.runtime.invalidateCompiledInstances?.();
                            vm.runtime.monitorBlocks?.deleteBlock?.(id);
                            vm.runtime.requestRemoveMonitor?.(id, true);
                        }
                        ownedVariables.get(target)?.delete(id);
                        alignVariables(vm, target, id, 'delete');
                        vm.runtime.emitTargetVariablesChanged(target.originalTargetId, [id, gone.type, 'delete', {name: gone.name}]);
                    }
                    if (renamed.length || removed.length) {
                        target.blocks.resetCache?.();
                        if (vm.editingTarget === target || target.isStage) vm.emitWorkspaceUpdate?.();
                    }
                    commitGuard?.committed();
                    for (const [id, item] of Object.entries(next)) {
                        vm.runtime.emitTargetVariablesChanged(target.originalTargetId,
                            [id, item.type, added.has(id) ? 'add' : renamed.includes(id) ? 'update' : 'change',
                                {name: item.name, value: item.value, isCloud: false}]);
                    }
                    vm.emitTargetsUpdate?.();
                }});
            sources.push({id: `sprite:${target.id}`, path: `${prefix}/sprite.json`, kind: 'sprite',
                ...(target.folder ? {folder: target.folder} : {}),
                takeOutcome: () => {
                    const hint = spriteHints.get(`sprite:${target.id}`);
                    spriteHints.delete(`sprite:${target.id}`);
                    return hint ? {hint} : undefined;
                },
                checkChild: (path, content) => {
                    checkReadTarget();
                    const relative = path.slice(prefix.length + 1);
                    const pagePath = path.startsWith(`${prefix}/`) ? pagePathOf(relative) : null;
                    if (!pagePath)
                        throw new FileError('E_CHECK_PATH', 'Check drafts at a safe .js block-page path under an existing canonical target directory', path);
                    if (pagesOf(target).files.some((item: Any) => item.path === pagePath))
                        throw new FileError('E_CHECK_PATH', 'Use the canonical existing page path or ID from list_files', path);
                    const stage = checkStage();
                    const foldedChild = expandFolded(content, target, stage);
                    const result = foldedChild.unresolved.length ? rejectedCompile(foldDiagnostics(foldedChild.unresolved, path)) :
                        compileDsl(foldedChild.text, {baseBlocks: {}, baseComments: {}, baseFrames: {}, globalAllowed: !!target.isModule, path,
                        sceneMenus: sceneMenusOf(vm), procedureBlocks: procedureContext(target, allTargets(vm)), schema: options.schema?.(),
                        variables: {self: target === stage ? {} : variables(target), stage: variables(stage)},
                        broadcasts: Object.fromEntries(Object.entries(stage.variables ?? {}).filter(([, item]) =>
                            (item as Any).type === 'broadcast_msg').map(([key, item]) => [(item as Any).name, key]))});
                    if (result.blocks && !result.diagnostics.length) result.diagnostics.push(...checkVariableFields(
                        result.blocks, [target, stage], result.createdVariables, Object.values(result.createdBroadcasts), path));
                    checkReadTarget();
                    return {valid: !!result.blocks && !result.diagnostics.length, diagnostics: result.diagnostics,
                        warnings: result.warnings, notes: result.notes, context: checkContext(path, stage, 'prospective')};
                },
                stamp: () => JSON.stringify([identity(target), {...target.toJSON(),
                    variables: variableState(target), costumes: target.getCostumes().map(mediaState),
                    costume: undefined, sounds: target.getSounds().map(mediaState),
                    extensionStorage: target.extensionStorage, stretch: target.stretch,
                    rotationCenterOffset: target.rotationCenterOffset, bubbleStyle: target.bubbleStyle,
                    interpolationSetting: target.interpolationSetting,
                    interpolationToleranceSetting: target.interpolationToleranceSetting}, target.blocks._scripts, sceneInfoOf(vm, target)]), get: () =>
                JSON.stringify({id: target.id, name: target.getName(), isStage: target.isStage,
                    ...(!target.isStage ? {x: target.x, y: target.y, direction: target.direction,
                        size: target.size, visible: target.visible, draggable: target.draggable,
                        rotationStyle: target.rotationStyle} : {}),
                    currentCostume: target.currentCostume, costumeCount: target.getCostumes().length,
                    soundCount: target.getSounds().length, ...sceneInfoOf(vm, target)}, null, 2) + '\n',
                /*
                 * 能改的：名字、位置、方向、大小、显隐、可拖动、旋转方式、当前造型（按编号，从 0 算）。
                 * id、是不是舞台、造型数、声音数是读的，写了也不管。舞台只认 currentCostume。
                 */
                put: (value, commitGuard) => {
                    guardTarget();
                    let next: Any;
                    try { next = JSON.parse(String(value)); } catch { throw new FileError('E_JSON', 'sprite.json must be JSON'); }
                    if (!next || Array.isArray(next) || typeof next !== 'object')
                        throw new FileError('E_JSON', 'sprite.json must be an object');
                    const properties: Record<string, unknown> = {};
                    const keys = target.isStage ? ['currentCostume'] : ['x', 'y', 'direction', 'size', 'currentCostume'];
                    for (const key of keys) {
                        if (next[key] === undefined) continue;
                        const n = Number(next[key]);
                        if (!Number.isFinite(n)) throw new FileError('E_JSON', `${key} must be a number`);
                        properties[key] = n;
                    }
                    if (!target.isStage) {
                        if (typeof next.name === 'string' && next.name.trim() && next.name.trim() !== target.getName())
                            properties.name = next.name.trim();
                        for (const key of ['visible', 'draggable']) {
                            if (typeof next[key] === 'boolean') properties[key] = next[key];
                        }
                        if (typeof next.rotationStyle === 'string') {
                            if (!['all around', 'left-right', "don't rotate"].includes(next.rotationStyle))
                                throw new FileError('E_JSON', 'Invalid rotationStyle');
                            properties.rotationStyle = next.rotationStyle;
                        }
                    }
                    // The VM batch hook suppresses setter/rename notifications until the exact receipt is captured.
                    vm.updateSpriteProperties(target.id, properties, {commitGuard: vmGuard(guardTarget, commitGuard)});
                },
                /*
                 * 删掉这个角色（连同它的造型、声音、积木页、装配）：和编辑器角色栏里删角色同一个 VM 方法。
                 * 舞台删不掉。按轮撤销靠它撤掉这一轮新建的角色；协作中要 edit.sprites。
                 */
                ...(!target.isStage ? {remove: (commitGuard?: CommitGuard) => {
                    guardTarget();
                    vm.deleteSprite(target.id, false, {commitGuard: vmGuard(guardTarget, commitGuard)});
                }} : {})});
            // 装配（引擎物体）：一个物体、一节一个文件（rigFiles.ts）。依赖编辑器的 objects，由编辑器注入
            if (options.rig) sources.push(...options.rig(target, prefix, guardTarget));
            sources.push({id: `costume-order:${target.id}`, path: `${prefix}/造型/order.json`, kind: 'order', // @i18n-ignore virtual path
                get: () => JSON.stringify(target.getCostumes().map((costume: Any) => ({
                    id: costume.id, name: costume.name, format: costume.dataFormat
                })), null, 2) + '\n'});
            for (const costume of target.getCostumes()) {
                const format = String(costume.dataFormat).toLowerCase();
                if (format !== 'svg' && format !== 'png') continue;
                const id = `costume:${target.id}:${costume.id}`;
                const kind = format as 'svg' | 'png';
                const costumePath = `${prefix}/造型/${segment(costume.name)}~${segment(String(costume.id).slice(0, 6))}.${format}`; // @i18n-ignore virtual path
                sources.push({id, path: costumePath,
                    kind, get: () => kind === 'svg' ? text(costume.asset) : data(costume.asset),
                    meta: () => ({size: assetLength(costume.asset), binary: kind === 'png'}),
                    stamp: () => JSON.stringify([identity(target), mediaState(costume)]),
                    removalEntity: () => `costume:${target.id}:${costume.id}`,
                    checkRemove: plan => {guardTarget(); assertCostumeRemovable(target, costumePath, plan);},
                    remove: commitGuard => removeCostume(vm, target, costume, costumePath, guardTarget, commitGuard),
                    put: async (value, commitGuard) => {
                        guardTarget();
                        const raw = JSON.stringify(mediaState(costume));
                        const commit = vmGuard(() => {guardTarget();
                            if (JSON.stringify(mediaState(costume)) !== raw) throw new FileError('E_CONFLICT', 'Costume changed');
                            if (!target.getCostumes().includes(costume)) throw new FileError('E_CONFLICT', 'Costume was replaced');
                        }, commitGuard);
                        if (kind === 'svg') {
                            if (typeof value !== 'string') throw new FileError('E_ENCODING', 'Expected SVG text');
                            validateSvg(value);
                            const [centerX, centerY] = svgCentre(value);
                            vm.updateSvgById(target.id, costume.id, value, centerX,
                                centerY, {origin: 'agent', commitGuard: commit});
                        } else {
                            const assetId = costume.assetId;
                            if (!(value instanceof Uint8Array) || value.length < 24 ||
                                ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => value[i] === byte))
                                throw new FileError('E_MEDIA', 'Expected PNG bytes');
                            const bitmap = await codec.png(value);
                            guardTarget();
                            if (costume.assetId !== assetId) throw new FileError('E_CONFLICT',
                                'Costume changed during decoding; reread it');
                            await putBitmap(vm, target, costume, bitmap, costume.rotationCenterX, costume.rotationCenterY,
                                costume.bitmapResolution || 1, commit);
                        }
                    }});
                if (kind === 'png') {
                    /*
                     * 同一张位图的字符画视图（像素画用）：读的时候解码成字符画，写回按字符画重画像素，
                     * 走和 .png 同一条路（updateBitmapById），画板、舞台跟着变。颜色太多就只读。
                     */
                    const pixelsPath = `${prefix}/造型/${segment(costume.name)}~${segment(String(costume.id).slice(0, 6))}.pixels.txt`; // @i18n-ignore virtual path
                    let colourCount = pixelColourCounts.get(costume) ?? 0;
                    sources.push({id: `pixels:${target.id}:${costume.id}`, path: pixelsPath, kind: 'pixels',
                        // Deleting the pixel view deletes the same costume as deleting its .png (also when the view is
                        // read-only because it has too many colours: the delete never needs the pixel text)
                        removalEntity: () => `costume:${target.id}:${costume.id}`,
                        canRemove: () => true,
                        // The text view is decoded from the png on read; before that, the png's byte length is the guess
                        estimate: () => ({size: assetLength(costume.asset), binary: false}),
                        checkRemove: plan => {guardTarget(); assertCostumeRemovable(target, pixelsPath, plan);},
                        remove: commitGuard => removeCostume(vm, target, costume, pixelsPath, guardTarget, commitGuard),
                        stamp: () => JSON.stringify([identity(target), mediaState(costume),
                            [...(pixelPalettes.get(costume.assetId) ?? [])]]),
                        get: async () => {
                            const bitmap = await codec.png(data(costume.asset));
                            // 存着的是放大过的位图（几个像素一格）：还原成一格一个字符
                            const view = fromStored({width: bitmap.width, height: bitmap.height, data: bitmap.data},
                                costume.bitmapResolution || 1, [costume.rotationCenterX, costume.rotationCenterY]);
                            const result = toPixelText(view.image, {rotationCenter: view.rotationCenter, scale: view.scale,
                                palette: pixelPalettes.get(costume.assetId)});
                            colourCount = result.colours;
                            pixelColourCounts.set(costume, colourCount);
                            return result.text ?? `# ${bitmap.width}×${bitmap.height} pixels, ${result.colours} colours: ` +
                                `too many for pixel art (max ${MAX_COLOURS}). Read-only; replace the .png instead.\n`;
                        },
                        canWrite: () => (pixelColourCounts.get(costume) ?? colourCount) <= MAX_COLOURS && options.canWrite?.() !== false,
                        put: async (value, commitGuard) => {
                            guardTarget();
                            if (colourCount > MAX_COLOURS) {
                                throw new FileError('E_READ_ONLY', `This costume has ${colourCount} colours; only pixel art (≤ ${MAX_COLOURS}) is editable as text. Replace the .png instead.`, pixelsPath);
                            }
                            let parsed: ReturnType<typeof parsePixelText>;
                            try { parsed = parsePixelText(String(value)); } catch (error) {
                                throw new FileError('E_PIXELS', (error as Error).message, pixelsPath);
                            }
                            const {image, meta} = parsed;
                            const scale = meta.scale ?? 1;
                            let stored: ReturnType<typeof toStored>;
                            try {
                                stored = toStored(image, scale, meta.rotationCenter ?? [image.width / 2, image.height]);
                            } catch (error) {
                                throw new FileError('E_PIXELS', (error as Error).message, pixelsPath);
                            }
                            const canonicalView = fromStored(stored.image, stored.resolution, stored.rotationCenter);
                            const canonical = toPixelText(canonicalView.image, {rotationCenter: canonicalView.rotationCenter,
                                scale: canonicalView.scale, palette: meta.palette});
                            if (canonical.text == null) throw new FileError('E_PIXELS', 'Written pixel projection cannot be represented', pixelsPath);
                            const canonicalText = canonical.text;
                            const raw = JSON.stringify(mediaState(costume));
                            const commit = vmGuard(() => {guardTarget();
                                if (!target.getCostumes().includes(costume) || JSON.stringify(mediaState(costume)) !== raw)
                                    throw new FileError('E_CONFLICT', 'Costume was replaced or changed');
                            }, commitGuard);
                            commit.committed = () => {
                                if (meta.palette) pixelPalettes.set(costume.assetId, meta.palette);
                                commitGuard?.committed(undefined, canonicalText);
                            };
                            await putBitmap(vm, target, costume, toImageData(stored.image), stored.rotationCenter[0],
                                stored.rotationCenter[1], stored.resolution, commit);
                        }});
                }
            }
            for (const sound of target.getSounds()) {
                const id = `sound:${target.id}:${sound.id}`;
                const soundPath = `${prefix}/声音/${segment(sound.name)}~${segment(String(sound.id).slice(0, 6))}`; // @i18n-ignore virtual path
                const scorePath = `${soundPath}.score.json`;
                sources.push({id: `score:${target.id}:${sound.id}`, path: scorePath, kind: 'score',
                    // A score is the editable view of a rendered sound: deleting it deletes the sound.
                    removalEntity: () => `sound:${target.id}:${sound.id}`,
                    remove: commitGuard => removeSound(vm, target, sound, scorePath, guardTarget, commitGuard),
                    stamp: () => JSON.stringify([identity(target), mediaState(sound)]),
                    get: async () => {
                        const chunks = await readChunks(data(sound.asset));
                        // The render format travels with the envelope (when not the default), so a read-modify-write keeps it
                        return scoreEnvelope(sound.assetId, chunks.gsco ?? null, inheritedScoreFormat(sound));
                    },
                    check: content => {
                        try { parseScore(content, sound.assetId); scoreFormat(content); return {valid: true, diagnostics: []}; }
                        catch (error) { return {valid: false, diagnostics: [{code: 'E_MEDIA',
                            message: (error as Error).message, line: 1, column: 1, severity: 'error'}]}; }
                    },
                    put: async (value, commitGuard) => {
                        guardTarget();
                        if (typeof value !== 'string') throw new FileError('E_ENCODING', 'Expected score JSON', scorePath);
                        const assetId = sound.assetId;
                        if (!codec.score) throw new FileError('E_MEDIA', 'Score rendering is unavailable', scorePath);
                        const raw = JSON.stringify(mediaState(sound));
                        const chunks = await readChunks(data(sound.asset));
                        guardTarget();
                        // Fields the envelope leaves out are inherited from the sound being replaced
                        const format: ScoreRenderOptions = {...inheritedScoreFormat(sound), ...scoreFormat(value)};
                        const {buffer, score, levels} = await renderLevelled(codec, parseScore(value, assetId),
                            wantsNormalize(value), guardTarget, format);
                        guardTarget();
                        if (sound.assetId !== assetId) throw new FileError('E_CONFLICT',
                            'Sound changed during score rendering; reread it', scorePath);
                        const bytes = await encodeWavAsync(buffer, {...chunks, gsco: score});
                        guardTarget();
                        if (sound.assetId !== assetId) throw new FileError('E_CONFLICT',
                            'Sound changed during encoding; reread it', scorePath);
                        const commit = vmGuard(() => {guardTarget();
                            if (!target.getSounds().includes(sound) || JSON.stringify(mediaState(sound)) !== raw)
                                throw new FileError('E_CONFLICT', 'Sound was replaced or changed');
                        }, commitGuard);
                        commit.committed = () => commitGuard?.committed(undefined, scoreEnvelope(sound.assetId, score, format));
                        vm.updateSoundBufferById(target.id, sound.id, buffer, bytes, {origin: 'agent', commitGuard: commit});
                        scoreLevels.set(`score:${target.id}:${sound.id}`, levels);
                    }});
                const audioPath = `${prefix}/声音/${segment(sound.name)}~${segment(String(sound.id).slice(0, 6))}.${sound.dataFormat}`; // @i18n-ignore virtual path
                sources.push({id, path: audioPath,
                    kind: 'audio', get: () => data(sound.asset),
                    meta: () => ({size: assetLength(sound.asset), binary: true}),
                    removalEntity: () => `sound:${target.id}:${sound.id}`,
                    remove: commitGuard => removeSound(vm, target, sound, audioPath, guardTarget, commitGuard),
                    stamp: () => JSON.stringify([identity(target), mediaState(sound)]), put: async (value, commitGuard) => {
                        guardTarget();
                        const assetId = sound.assetId;
                        if (!(value instanceof Uint8Array) || String.fromCharCode(...value.subarray(0, 4)) !== 'RIFF' ||
                            String.fromCharCode(...value.subarray(8, 12)) !== 'WAVE')
                            throw new FileError('E_MEDIA', 'Expected WAV bytes');
                        const raw = JSON.stringify(mediaState(sound));
                        const buffer = await codec.audio(value);
                        guardTarget();
                        if (sound.assetId !== assetId) throw new FileError('E_CONFLICT',
                            'Sound changed during decoding; reread it');
                        // VM/storage retain soundEncoding verbatim: preserve the Uint8Array byte contract.
                        // A standalone copy also excludes unrelated backing-buffer bytes from subarray uploads.
                        vm.updateSoundBufferById(target.id, sound.id, buffer, new Uint8Array(value), {origin: 'agent',
                                commitGuard: vmGuard(() => {guardTarget();
                                    if (!target.getSounds().includes(sound) || JSON.stringify(mediaState(sound)) !== raw)
                                    throw new FileError('E_CONFLICT', 'Sound was replaced or changed');
                                }, commitGuard)});
                    }});
            }
        }
    }
    sources.push(...testFileSources(vm, () => {
        options.context?.assertCurrent(); options.assertCurrent?.();
    }, () => options.canWrite?.() !== false));
    for (const asset of vm.runtime.gandi?.assets ?? []) {
        // 自动化测试文件（见 testFiles.ts）单独成一类，不在这里列。
        if (asset.name.startsWith(TEST_ASSET_PREFIX) && asset.dataFormat === 'json' &&
            /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(asset.name.slice(TEST_ASSET_PREFIX.length))) continue;
        // 文件可能在角色或文件夹里：读写删都按 id 找，名字用完整路径（根目录的就是文件名）。
        const fileName: string = vm.runtime.gandi?.pathOf ? vm.runtime.gandi.pathOf(asset) : `${asset.name}.${asset.dataFormat}`;
        const byId = (): Any => vm.getGandiAssetById(asset.id);
        const isRoot = !vm.runtime.gandi?.placeOf?.(asset)?.owner;
        if (isRoot && asset.name.startsWith(scriptAssetPrefix)) {
            const name = asset.name.slice(scriptAssetPrefix.length);
            if (asset.dataFormat !== 'js' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) continue;
            const path = `/自动化/scripts/${name}.js`; // @i18n-ignore virtual path
            sources.push({id: `script:${asset.id}`, path, kind: 'script',
                revSeed: () => JSON.stringify([identity(asset), identity(byId()?.asset)]),
                get: () => text(byId()?.asset), put: (value, commitGuard) => {
                    guard();
                    if (typeof value !== 'string') throw new FileError('E_ENCODING', 'Script must be text', path);
                    if (new TextEncoder().encode(value).length > scriptLimit)
                        throw new FileError('E_SIZE', 'Script exceeds 256 KiB', path);
                    vm.updateGandiAssetData(fileName, value, {commitGuard: vmGuard(guard, commitGuard)});
                }, remove: commitGuard => {
                    guard();
                    vm.deleteGandiAssetById(asset.id, {commitGuard: vmGuard(guard, commitGuard)});
                }});
            continue;
        }
        // 路径的每一段各自转义，段与段之间的 / 保留，AI 看到的就是 角色/文件夹/文件名。
        sources.push({id: `code:${asset.id}`, path: `/代码/${fileName.split('/').map(segment).join('/')}`, kind: 'code', // @i18n-ignore virtual path
            revSeed: () => JSON.stringify([identity(asset), identity(byId()?.asset)]),
            get: () => text(byId()?.asset), put: (value, commitGuard) => {
                guard();
                if (typeof value !== 'string') throw new FileError('E_ENCODING', 'Code must be text');
                vm.updateGandiAssetData(fileName, value, {commitGuard: vmGuard(guard, commitGuard)});
            }, remove: commitGuard => {
                guard();
                vm.deleteGandiAssetById(asset.id, {commitGuard: vmGuard(guard, commitGuard)});
            }});
    }
    return sources.map(file => ({...file, canWrite: () =>
        options.canWrite?.() !== false && file.canWrite?.() !== false,
    ...(file.canRemove ? {canRemove: () => options.canWrite?.() !== false && file.canRemove!()} : {})}));
};
