import {engine} from '@/vm/engine';
import {describeBlock} from '@/debug/session';
import {fileLabel, listFiles, onCodeFilesChanged} from '@/files/codeFiles';
import {resolveBlockPage} from './blockPage';
import {getScenesSnapshot} from '@/scenes/useScenes';
import {matchQuery, tokenize} from './match';
import {t as i18nT, tm} from '@/i18n';
import {displayName} from '@/vm/displayName';

/**
 * 全局搜索的索引与匹配。
 *
 * 搜的是 VM 里的数据，不是画出来的积木：别的角色、别的场景的工作区多半没开，画出来
 * 的只有眼前这一个。积木的文字用调试面板那张 opcode → 中文的表现拼（describeBlock），
 * 字段值、菜单里的选项都带上，搜「移动 10」能命中「移动 (10) 步」，拼音「yidong」「yd」也行
 * （match.ts）；opcode 也参与匹配，会写扩展的人搜 `motion_movesteps` 也找得到。
 *
 * 索引按需重建：作品一改（PROJECT_CHANGED / targetsUpdate / 积木页变动）就作废，下次
 * 敲字再建。一万块积木建一次几十毫秒，不值得增量维护。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type HitKind =
    | 'block' | 'sprite' | 'page' | 'costume' | 'sound'
    | 'variable' | 'list' | 'broadcast' | 'comment';

export const KIND_LABEL: Record<HitKind, string> = {
    block: tm('积木'), sprite: tm('角色'), page: tm('积木页'), costume: tm('造型'), sound: tm('声音'),
    variable: tm('变量'), list: tm('列表'), broadcast: tm('广播'), comment: tm('注释')
};

/** 列表里分组的顺序：积木最前，它是这个功能的主角。 */
export const KIND_ORDER: HitKind[] = [
    'block', 'sprite', 'page', 'costume', 'sound', 'variable', 'list', 'broadcast', 'comment'
];

export interface Hit {
    kind: HitKind;
    /** 稳定的唯一键，列表的 key 和选中态用。 */
    key: string;
    targetId: string;
    targetName: string;
    /** 在哪个场景；单场景作品是空串。 */
    sceneName: string;
    /** 主文字：积木的话是拼出来的中文。 */
    text: string;
    /** 副文字：opcode、路径、类型之类，也参与匹配，分数低一档。 */
    sub: string;
    blockId?: string;
    opcode?: string;
    fileId?: string;
    fileName?: string;
    assetIndex?: number;
    variableId?: string;
    commentId?: string;
}

export interface Match {
    hit: Hit;
    score: number;
    /** text 里命中的区间 [起, 止)，画高亮用。 */
    ranges: Array<[number, number]>;
}

/* --- 索引 --------------------------------------------------------------- */

let cache: Hit[] | null = null;
let armed = false;

export const invalidateSearchIndex = (): void => {
    cache = null;
};

/** 第一次用到才挂监听：模块装载时 VM 可能还没起来。 */
const arm = (): void => {
    if (armed) {
        return;
    }
    const vm = engine.vm as Any;
    if (!vm?.runtime) {
        return;
    }
    armed = true;
    vm.runtime.on?.('PROJECT_CHANGED', invalidateSearchIndex);
    vm.on?.('targetsUpdate', invalidateSearchIndex);
    vm.on?.('workspaceUpdate', invalidateSearchIndex);
    onCodeFilesChanged(invalidateSearchIndex);
};

const allTargets = (): Any[] => {
    const runtime = (engine.vm as Any)?.runtime;
    if (!runtime) {
        return [];
    }
    const list: Any[] = runtime.scenes?.allOriginalTargets?.() ??
        runtime.targets.filter((t: Any) => t.isOriginal);
    return list.filter(t => t && t.isOriginal !== false);
};

const nameOf = (target: Any): string => (target.isStage ? i18nT('舞台') : displayName(String(target.getName?.() ?? target.sprite?.name ?? ''), true));

/** 多场景作品里标一下在哪一幕；单场景什么都不标。 */
const sceneNamer = (): ((target: Any) => string) => {
    const runtime = (engine.vm as Any)?.runtime;
    const scenes = getScenesSnapshot().scenes;
    if (!runtime?.scenes || scenes.length <= 1) {
        return () => '';
    }
    return target => {
        try {
            const scene = runtime.scenes.sceneOfTarget?.(target.id);
            if (scene) {
                return String(scene.name ?? '');
            }
            return target.sceneSet ? i18nT('跨场景') : '';
        } catch {
            return '';
        }
    };
};

const VARIABLE_KIND: Record<string, HitKind> = {'': 'variable', list: 'list', broadcast_msg: 'broadcast'};

/**
 * 扩展积木的文字模板：opcode → 「文字 {参数} 文字」，连同它属于哪个扩展。
 *
 * 调试面板那张表只认原版积木；扩展的文字 VM 在 _convertBlockForScratchBlocks 里已经
 * 按当前语言翻好、写进给积木库的 JSON（message0 … 里 %1 %2 是参数），这里反过来读：
 * %n 换成参数名，图标和分隔符那种没名字的参数去掉，多行（带分支的）拼成一行。
 */
const extensionTemplates = (): Map<string, {text: string; category: string}> => {
    const map = new Map<string, {text: string; category: string}>();
    const runtime = (engine.vm as Any)?.runtime;
    for (const cat of (runtime?._blockInfo ?? []) as Any[]) {
        const category = String(cat?.name ?? cat?.id ?? '');
        for (const entry of (cat?.blocks ?? []) as Any[]) {
            const json = entry?.json;
            if (!json?.type) {
                continue;
            }
            const lines: string[] = [];
            for (let n = 0; json[`message${n}`] !== undefined; n++) {
                const args: Any[] = json[`args${n}`] ?? [];
                const line = String(json[`message${n}`]).replace(/%(\d+)/g, (_, k) => {
                    const arg = args[Number(k) - 1];
                    return arg?.name ? `{${arg.name}}` : '';
                });
                lines.push(line.trim());
            }
            const text = lines.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
            if (text) {
                map.set(String(json.type), {text, category});
            }
        }
    }
    return map;
};

/**
 * 自制积木：定义块写「定义 名字 [参数名]」，调用块写「名字 填的值」。
 *
 * 调试面板那张表把 proccode 原样放出来，%s %n %b 都还在，搜 sd 会命中「%s 大」——
 * 那不是人写的字。参数按 argumentids 一个个对到输入上，取影子块里填的值。
 */
const describeProcedure = (block: Any, container: Any): string | null => {
    const opcode = String(block.opcode ?? '');
    const valueOf = (inputName: string): string => {
        const input = block.inputs?.[inputName];
        const inner = input?.block && container ? container.getBlock?.(input.block) : null;
        if (inner?.shadow && inner.fields) {
            const first = Object.values(inner.fields)[0] as Any;
            if (first && first.value !== undefined) {
                const v = String(first.value);
                return v.length > 12 ? `${v.slice(0, 11)}…` : v;
            }
        }
        return '…';
    };
    if (opcode === 'procedures_call' || opcode === 'procedures_call_with_return') {
        const proccode = String(block.mutation?.proccode ?? '');
        let ids: string[] = [];
        try {
            ids = JSON.parse(block.mutation?.argumentids ?? '[]');
        } catch {
            ids = [];
        }
        let n = 0;
        return proccode.replace(/%[snb]/g, () => valueOf(ids[n++] ?? ''));
    }
    if (opcode === 'procedures_definition') {
        const proto = block.inputs?.custom_block?.block && container ? container.getBlock?.(block.inputs.custom_block.block) : null;
        const proccode = String(proto?.mutation?.proccode ?? '');
        let names: string[] = [];
        try {
            names = JSON.parse(proto?.mutation?.argumentnames ?? '[]');
        } catch {
            names = [];
        }
        let n = 0;
        return i18nT('定义 {p}', {p: proccode.replace(/%[snb]/g, () => `[${names[n++] ?? ''}]`)}).trim();
    }
    return null;
};

/** 把模板里的 {参数} 换成这块积木上填的值：字段直接取，影子块取它的第一个字段，别的积木就是「…」。 */
const fillTemplate = (template: string, block: Any, container: Any): string =>
    template.replace(/\{(\w+)\}/g, (_, key) => {
        const field = block.fields?.[key];
        if (field && field.value !== undefined) {
            return String(field.value);
        }
        const input = block.inputs?.[key];
        if (input?.block && container) {
            const inner = container.getBlock?.(input.block);
            if (inner?.shadow && inner.fields) {
                const first = Object.values(inner.fields)[0] as Any;
                if (first && first.value !== undefined) {
                    const v = String(first.value);
                    return v.length > 12 ? `${v.slice(0, 11)}…` : v;
                }
            }
        }
        return '…';
    });

/** 填的是字面值的影子块字段（数字、文字、颜色）：不是「选了哪一个」。 */
const LITERAL_FIELDS = new Set(['NUM', 'TEXT', 'COLOUR']);

/**
 * 积木上「选了哪一个」的那些名字：下拉菜单里的造型、声音、背景、角色，以及变量、
 * 列表、广播。
 *
 * 文字模板没给它们留位置的积木（「播放声音 (喵▾)」的模板就只有「播放声音」），
 * 搜声音的名字搜不到用它的积木。这里把模板里还没有的补在后面。只收用户起的名字：
 * 下拉菜单影子块的值（`sound_sounds_menu` 的 SOUND_MENU 这种）和带 id 的字段（变量、
 * 列表、广播）；`_random_` 这类内部值和填的数字、文字不收，免得每块积木后面拖一串。
 */
const pickedNames = (block: Any, container: Any): string[] => {
    const out: string[] = [];
    const take = (value: unknown): void => {
        const v = String(value ?? '').trim();
        if (v && !/^_.*_$/.test(v)) {
            out.push(v);
        }
    };
    for (const field of Object.values(block.fields ?? {}) as Any[]) {
        if (field?.id) {
            take(field.value);
        }
    }
    for (const input of Object.values(block.inputs ?? {}) as Any[]) {
        const inner = input?.block && container ? container.getBlock?.(input.block) : null;
        if (!inner?.shadow || !inner.fields) {
            continue;
        }
        for (const [name, field] of Object.entries(inner.fields) as Array<[string, Any]>) {
            if (!LITERAL_FIELDS.has(name)) {
                take(field?.value);
            }
        }
    }
    return out;
};

/**
 * 直接填在输入框里的字面值（数字、文字、颜色）。模板里没给它留位置的积木
 * （「= 」「< 」这类，模板只有符号），搜它填的字就搜不到。这里取出来，模板里
 * 还没有的放进副文字：不改主文字，也不会让每块积木后面拖一串。
 */
const literalValues = (block: Any, container: Any, text: string): string[] => {
    const out: string[] = [];
    for (const input of Object.values(block.inputs ?? {}) as Any[]) {
        const inner = input?.block && container ? container.getBlock?.(input.block) : null;
        if (!inner?.shadow || !inner.fields) {
            continue;
        }
        for (const [name, field] of Object.entries(inner.fields) as Array<[string, Any]>) {
            const v = String(field?.value ?? '').trim();
            if (LITERAL_FIELDS.has(name) && v && !text.includes(v)) {
                out.push(v);
            }
        }
    }
    return out;
};

/**
 * 模板里没有的名字补在后面。模板填进去的长名字是截过的（describeBlock 只留 11 个字），
 * 按截过的样子认，别再补一遍全名。
 */
const withPickedNames = (text: string, names: string[]): string => {
    const extra = names.filter(name => !text.includes(name.length > 12 ? name.slice(0, 11) : name));
    return extra.length ? `${text} ${extra.join(' ')}` : text;
};

const build = (): Hit[] => {
    const hits: Hit[] = [];
    const sceneOf = sceneNamer();
    const ext = extensionTemplates();
    for (const target of allTargets()) {
        const targetId: string = target.id;
        const targetName = nameOf(target);
        const sceneName = sceneOf(target);
        const base = {targetId, targetName, sceneName};

        const costumes: Any[] = target.sprite?.costumes ?? target.getCostumes?.() ?? [];
        const sounds: Any[] = target.sprite?.sounds ?? target.getSounds?.() ?? [];
        hits.push({
            ...base, kind: 'sprite', key: `sprite:${targetId}`, text: targetName,
            sub: target.isStage ? i18nT('舞台') : i18nT('{length} 个造型 · {length2} 个声音', {length: costumes.length, length2: sounds.length})
        });

        for (const file of listFiles(targetId)) {
            hits.push({
                ...base, kind: 'page', key: `page:${targetId}:${file.id}`,
                text: fileLabel(targetId, file.id), sub: file.path, fileId: file.id
            });
        }

        const blocks: Record<string, Any> = target.blocks?._blocks ?? {};
        const container = target.blocks;
        for (const id of Object.keys(blocks)) {
            const block = blocks[id];
            if (!block || block.shadow) {
                continue;
            }
            const opcode = String(block.opcode ?? '');
            const known = ext.get(opcode);
            let text = '';
            let names: string[] = [];
            let literals: string[] = [];
            try {
                // 扩展积木按 VM 翻好的模板填；原版积木走调试面板那张表（菜单值也翻成中文）。
                text = describeProcedure(block, container) ??
                    (known ? fillTemplate(known.text, block, container) : describeBlock(block, container));
                names = pickedNames(block, container);
                text = withPickedNames(text, names);
                literals = literalValues(block, container, text);
            } catch {
                text = opcode;
            }
            const fileId = resolveBlockPage(targetId, id) ?? undefined;
            // 全名也放进副文字：主文字里的长名字是截过的，搜全名照样要命中。
            const sub = [known ? `${known.category} ${opcode}` : opcode, ...names, ...literals].join(' ');
            hits.push({
                ...base, kind: 'block', key: `block:${targetId}:${id}`,
                text, sub, blockId: id, opcode,
                fileId, fileName: fileId ? fileLabel(targetId, fileId) : ''
            });
        }

        costumes.forEach((costume, index) => {
            hits.push({
                ...base, kind: 'costume', key: `costume:${targetId}:${index}`,
                text: displayName(String(costume?.name ?? '')), sub: i18nT('造型'), assetIndex: index
            });
        });
        sounds.forEach((sound, index) => {
            hits.push({
                ...base, kind: 'sound', key: `sound:${targetId}:${index}`,
                text: displayName(String(sound?.name ?? '')), sub: i18nT('声音'), assetIndex: index
            });
        });

        const variables: Record<string, Any> = target.variables ?? {};
        for (const id of Object.keys(variables)) {
            const v = variables[id];
            const kind = VARIABLE_KIND[String(v?.type ?? '')];
            if (!kind || !v?.name) {
                continue;
            }
            hits.push({
                ...base, kind, key: `${kind}:${targetId}:${id}`, text: String(v.name),
                sub: `${i18nT(KIND_LABEL[kind])} · ${target.isStage ? i18nT('全局') : i18nT('本角色')}`, variableId: id
            });
        }

        const comments: Record<string, Any> = target.comments ?? {};
        for (const id of Object.keys(comments)) {
            const c = comments[id];
            const text = String(c?.text ?? '').trim();
            if (!text) {
                continue;
            }
            hits.push({
                ...base, kind: 'comment', key: `comment:${targetId}:${id}`,
                text: text.length > 160 ? `${text.slice(0, 159)}…` : text,
                sub: c.blockId ? i18nT('积木上的注释') : i18nT('注释'), commentId: id, blockId: c.blockId ?? undefined
            });
        }
    }
    return hits;
};

/** 全部条目；作品没改就是上一次的那份。 */
export const searchIndex = (): Hit[] => {
    arm();
    if (!cache) {
        cache = build();
    }
    return cache;
};

/* --- 匹配 --------------------------------------------------------------- */

export interface SearchOptions {
    kinds?: HitKind[] | null;
    /** 只看这个角色的。 */
    targetId?: string | null;
    /** 正在编辑的角色：同分时它的排前面。 */
    editingId?: string | null;
    limit?: number;
}

/**
 * 按词打分，算法在 match.ts（原文 > 全拼 > 首字母 > 顺序模糊）。每个词都得在某处
 * 命中，否则整条不算；主文字里命中比 opcode / 角色名里命中值钱。分数相同的，正在
 * 编辑的角色先来，再按种类，再短的排前面 —— 短的更像是「就是这块」。
 */
export const searchHits = (query: string, hits: Hit[], options: SearchOptions = {}): Match[] => {
    const words = tokenize(query);
    if (words.length === 0) {
        return [];
    }
    const kinds = options.kinds && options.kinds.length ? new Set(options.kinds) : null;
    const out: Match[] = [];
    for (const hit of hits) {
        if (kinds && !kinds.has(hit.kind)) {
            continue;
        }
        if (options.targetId && hit.targetId !== options.targetId) {
            continue;
        }
        const got = matchQuery(words, hit.text, [
            {text: hit.sub, score: 30},
            {text: hit.targetName, score: 15}
        ]);
        if (!got) {
            continue;
        }
        const mine = options.editingId && hit.targetId === options.editingId ? 6 : 0;
        out.push({hit, score: got.score + mine, ranges: got.ranges});
    }
    out.sort((a, b) =>
        b.score - a.score ||
        KIND_ORDER.indexOf(a.hit.kind) - KIND_ORDER.indexOf(b.hit.kind) ||
        a.hit.text.length - b.hit.text.length);
    return options.limit ? out.slice(0, options.limit) : out;
};

/* --- 最近搜过 ------------------------------------------------------------ */

const RECENT_KEY = 'gandi3.search.recent';
const RECENT_MAX = 8;

export const recentQueries = (): string[] => {
    try {
        const raw = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]');
        return Array.isArray(raw) ? raw.filter(x => typeof x === 'string') : [];
    } catch {
        return [];
    }
};

export const noteQuery = (query: string): void => {
    const q = query.trim();
    if (!q) {
        return;
    }
    const next = [q, ...recentQueries().filter(x => x !== q)].slice(0, RECENT_MAX);
    try {
        window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
        // 存不下就算了，下次再记。
    }
};
