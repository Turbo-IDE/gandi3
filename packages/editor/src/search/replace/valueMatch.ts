import {engine, targetById} from '@/vm/engine';
import {allOriginalTargets} from '@/blocks/crossTargetEdit';
import {fileLabel, fileOfBlock, isRootFile} from '@/files/codeFiles';
import {getScenesSnapshot} from '@/scenes/useScenes';
import {currentFileOf} from '@/files/currentFile';
import {t as i18nT, tm} from '@/i18n';

/**
 * 值替换的「找」那一半：在 VM 数据上找出所有要改的值。
 *
 * 跑的是 `target.blocks._blocks`，不是画出来的积木 —— 一个作品里同时开着的工作区
 * 最多几个，而要搜的角色有一百多个，绝大多数连工作区都没有。全局搜索
 * （`search/index.ts`）是同一个道理，枚举的写法也是从那边来的。
 *
 * 这里**只算不改**：算出来的每一条都带着「现在是什么」和「改完是什么」，面板把两
 * 头都画成真积木让人确认，写入是 `valueApply.ts` 的事。搜错了没有后果，替换错了作
 * 品就坏了，所以中间必须隔一道人眼。
 *
 * 「改名不是替换」这条规矩也在这里：变量、列表、广播、造型、声音、角色、自制积木
 * 的参数，积木上存的是**名字**，它们各自有专门的改名入口会把所有引用一起改。用替
 * 换去改其中一处，只会把这一处指到一个不存在的名字上。所以这些字段一律不改，但**
 * 会列出来**，写明为什么不改，面板据此提示「你要找的可能是『重命名』」。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 在哪一类东西里找。 */
export type ValueKind = 'number' | 'text' | 'dropdown' | 'comment';

export const KIND_LABEL: Record<ValueKind, string> = {
    number: tm('数字'), text: tm('文字'), dropdown: tm('下拉选项'), comment: tm('注释')
};

/**
 * 找的范围。
 *
 * 「这一处」不是一个更小的范围，是一种**做法**：在当前角色里找出来，然后一条一条
 * 点着改（相当于文本编辑器的「替换」按钮，对着「全部替换」）。
 */
export type ReplaceScope = 'here' | 'file' | 'sprite' | 'scene' | 'project';

export const SCOPE_LABEL: Record<ReplaceScope, string> = {
    here: tm('这一处'), file: tm('本代码页'), sprite: tm('当前角色'), scene: tm('当前场景'), project: tm('整个作品')
};

export interface ValueQuery {
    find: string;
    to: string;
    kinds: ValueKind[];
    whole: boolean;
    matchCase: boolean;
    scope: ReplaceScope;
}

export type RenameKind = 'variable' | 'list' | 'broadcast' | 'costume' | 'sound' | 'sprite' | 'argument';

export const RENAME_LABEL: Record<RenameKind, string> = {
    variable: tm('变量名'), list: tm('列表名'), broadcast: tm('广播名'), costume: tm('造型名'),
    sound: tm('声音名'), sprite: tm('角色名'), argument: tm('自制积木的参数名')
};

export interface ValueHit {
    /** 列表的 key，也是勾选状态的键。 */
    key: string;
    kind: ValueKind;
    targetId: string;
    targetName: string;
    /** 多场景作品里标一下在哪一幕；单场景是空串。 */
    sceneName: string;
    fileId: string;
    fileName: string;
    /** 值挂在哪块积木上；注释没有。 */
    blockId?: string;
    fieldName?: string;
    commentId?: string;
    opcode: string;
    /**
     * 画成积木时画哪一块。
     *
     * 数字槽本身是一块光秃秃的椭圆，画出来是「(10)」，看不出是哪儿的 10；画它的父
     * 块才是「移动 (10) 步」。
     */
    drawId?: string;
    before: string;
    after: string;
    /** 不为空 = 这一条不改，这是原因，逐条写在列表里。 */
    skip?: string;
    /** 这条属于「其实你想改名」那一类；面板拿它提示改名入口。 */
    rename?: RenameKind;
    /** 变量 / 列表 / 广播的 id，改名按钮要用。 */
    variableId?: string;
}

/* --- 哪个字段算哪一类 ------------------------------------------------------ */

/** 数字槽：积木库里这几种影子块都是一个数字输入框。 */
const NUMBER_SHADOWS = new Set([
    'math_number', 'math_integer', 'math_whole_number', 'math_positive_number', 'math_angle'
]);

/** 颜色有专门的取色器，按字符串替换 `#ff8000` 只会把人带进坑里。 */
const SKIP_SHADOWS = new Set(['colour_picker']);

/**
 * 字段里存的是一个**名字**，不是一个值。
 *
 * 变量 / 列表 / 广播在字段上还带着 id，按 id 认最准；剩下这些（造型、声音、角色）
 * 只有名字，所以按字段名认 —— 这几个名字是积木库定死的。
 */
const NAME_FIELDS: Record<string, RenameKind> = {
    COSTUME: 'costume',
    BACKDROP: 'costume',
    SOUND_MENU: 'sound',
    TOWARDS: 'sprite',
    TO: 'sprite',
    DISTANCETOMENU: 'sprite',
    TOUCHINGOBJECTMENU: 'sprite',
    CLONE_OPTION: 'sprite',
    OBJECT: 'sprite'
};

const VARIABLE_FIELD: Record<string, RenameKind> = {
    VARIABLE: 'variable', LIST: 'list', BROADCAST_OPTION: 'broadcast', BROADCAST_INPUT: 'broadcast'
};

interface FieldClass {
    kind: ValueKind;
    rename?: RenameKind;
}

/**
 * 这个字段属于哪一类，以及它是不是个名字。
 *
 * 只看 VM 里的数据 —— opcode、字段名、字段上有没有 id。问积木库要「这个字段是不是
 * 下拉」得先把积木造出来，而这里一趟要走过上万块积木。
 * @param block VM 里的积木。
 * @param name 字段名。
 * @param field 字段。
 * @return 分类；这个字段不该参与替换就是 null。
 */
const classify = (block: Any, name: string, field: Any): FieldClass | null => {
    const opcode = String(block.opcode ?? '');
    if (SKIP_SHADOWS.has(opcode)) {
        return null;
    }
    if (VARIABLE_FIELD[name] && field?.id) {
        return {kind: 'dropdown', rename: VARIABLE_FIELD[name]};
    }
    if (NAME_FIELDS[name]) {
        return {kind: 'dropdown', rename: NAME_FIELDS[name]};
    }
    if (opcode.startsWith('argument_reporter') && name === 'VALUE') {
        return {kind: 'dropdown', rename: 'argument'};
    }
    if (block.shadow) {
        if (NUMBER_SHADOWS.has(opcode) && name === 'NUM') {
            return {kind: 'number'};
        }
        if (opcode === 'text' && name === 'TEXT') {
            return {kind: 'text'};
        }
        // 剩下的影子块都是菜单（`..._menu`），里面是一个下拉。
        return {kind: 'dropdown'};
    }
    // 正经积木上的字段，除了上面那几种名字，都是下拉（效果、旋转方式、按键…）。
    return {kind: 'dropdown'};
};

/* --- 字面量替换 ----------------------------------------------------------- */

/**
 * 一个值里把 find 换成 to；一处都没有就是 null。
 *
 * 不走正则：用户打进框里的是字面量，`.` `*` `(` 不该有特殊意思，而「把 (10) 换成
 * (15)」是很常见的一句话。正则留给三期。
 * @param value 现在的值。
 * @param q 这次查找的条件。
 * @return 改完的值，或者 null 表示没命中。
 */
export const replaceIn = (value: string, q: ValueQuery): string | null => {
    const find = q.find;
    if (!find) {
        return null;
    }
    if (q.whole) {
        const same = q.matchCase ? value === find : value.toLowerCase() === find.toLowerCase();
        return same ? q.to : null;
    }
    const hay = q.matchCase ? value : value.toLowerCase();
    const needle = q.matchCase ? find : find.toLowerCase();
    let at = hay.indexOf(needle);
    if (at < 0) {
        return null;
    }
    let out = '';
    let from = 0;
    while (at >= 0) {
        out += value.slice(from, at) + q.to;
        from = at + needle.length;
        at = hay.indexOf(needle, from);
    }
    return out + value.slice(from);
};

/* --- 范围 ---------------------------------------------------------------- */

export const nameOf = (target: Any): string =>
    (target.isStage ? i18nT('舞台') : String(target.getName?.() ?? target.sprite?.name ?? ''));

/**
 * 这块积木属于哪一页。
 *
 * 「在哪一页」是记在**整段脚本的头一块**上的（`files/codeFiles` 的 assign），中间那
 * 些积木谁也没给它们记过；直接拿一块数字槽去问，问到的永远是第一页。所以先顺着
 * parent 走到头。
 * @param blocks 这个角色的全部积木。
 * @param targetId 角色。
 * @param blockId 从哪块开始往上走。
 * @return 页 id。
 */
export const fileOf = (blocks: Record<string, Any>, targetId: string, blockId: string): string => {
    let id = blockId;
    let guard = 0;
    while (blocks[id]?.parent && guard < 10000) {
        id = String(blocks[id].parent);
        guard += 1;
    }
    return fileOfBlock(targetId, id);
};

/**
 * 组头上写的页名。
 *
 * 一个角色多半只有一页，那一页叫什么组头上已经有角色名了，再写一遍是重复；所以只
 * 有真的分了页的时候才写。
 * @param targetId 角色。
 * @param fileId 页。
 * @return 页名，或者空串。
 */
export const pageName = (targetId: string, fileId: string): string =>
    (fileId && !isRootFile(targetId, fileId) ? fileLabel(targetId, fileId) : '');

/** 多场景作品里这条在哪一幕；单场景一律空串，免得每行都挂一个没用的字。 */
export const sceneNamer = (): ((target: Any) => string) => {
    const runtime = (engine.vm as Any)?.runtime;
    if (!runtime?.scenes?.sceneOfTarget || getScenesSnapshot().scenes.length <= 1) {
        return () => '';
    }
    return (target: Any) => {
        try {
            return String(runtime.scenes.sceneOfTarget(target.id)?.name ?? '');
        } catch {
            return '';
        }
    };
};

/**
 * 这次要走过哪些角色。
 *
 * 「当前场景」和「整个作品」在多场景作品里是两件事：`runtime.targets` 只有当前这一
 * 幕，别的幕的角色要问场景表（`crossTargetEdit.allOriginalTargets`）。
 * @param scope 范围。
 * @return 角色原型，不含克隆体。
 */
export const scopeTargets = (scope: ReplaceScope): Any[] => {
    const vm = engine.vm as Any;
    if (scope === 'project') {
        return allOriginalTargets();
    }
    if (scope === 'scene') {
        return (vm?.runtime?.targets ?? []).filter((t: Any) => t && t.isOriginal !== false);
    }
    const editing = vm?.editingTarget;
    return editing ? [editing] : [];
};

/* --- 找 ------------------------------------------------------------------ */

/** 列表最多摆这么多条；再多就该把范围缩小，几千行没人一条条看。 */
export const MAX_ROWS = 400;

export interface FindResult {
    hits: ValueHit[];
    /** 命中了但没列出来的处数 —— 这些**不会**被改。 */
    hidden: number;
    /** 走完全部数据用了多少毫秒，面板上显示。 */
    ms: number;
    /** 走过了多少个角色。 */
    targets: number;
}

/**
 * 找出这次查找命中的所有值。
 * @param q 查找条件。
 * @return 命中的条目（含不改的那些，它们带着 skip 原因）。
 */
export const findValues = (q: ValueQuery): FindResult => {
    const t0 = performance.now();
    const hits: ValueHit[] = [];
    let hidden = 0;
    const targets = scopeTargets(q.scope);
    if (!q.find) {
        return {hits, hidden, ms: 0, targets: targets.length};
    }
    const kinds = new Set(q.kinds);
    const sceneOf = sceneNamer();
    const wantFile = q.scope === 'file';
    const push = (hit: ValueHit): void => {
        if (hits.length >= MAX_ROWS) {
            hidden += 1;
            return;
        }
        hits.push(hit);
    };

    for (const target of targets) {
        const targetId: string = target.id;
        const targetName = nameOf(target);
        const sceneName = sceneOf(target);
        const onlyFile = wantFile ? currentFileOf(targetId) : '';
        const blocks: Record<string, Any> = target.blocks?._blocks ?? {};

        if (kinds.has('number') || kinds.has('text') || kinds.has('dropdown')) {
            for (const blockId of Object.keys(blocks)) {
                const block = blocks[blockId];
                const fields = block?.fields;
                if (!fields) {
                    continue;
                }
                for (const name of Object.keys(fields)) {
                    const field = fields[name];
                    const value = field?.value;
                    if (value === undefined || value === null) {
                        continue;
                    }
                    const klass = classify(block, name, field);
                    if (!klass || !kinds.has(klass.kind)) {
                        continue;
                    }
                    const before = String(value);
                    const after = replaceIn(before, q);
                    if (after === null || after === before) {
                        continue;
                    }
                    // 数字槽画它的父块：「(10)」看不出是哪儿的 10，「移动 (10) 步」才看得出。
                    const drawId = block.shadow && block.parent ? String(block.parent) : blockId;
                    const fileId = fileOf(blocks, targetId, blockId);
                    if (wantFile && onlyFile && fileId && fileId !== onlyFile) {
                        continue;
                    }
                    push({
                        key: `f:${targetId}:${blockId}:${name}`,
                        kind: klass.kind,
                        targetId, targetName, sceneName,
                        fileId, fileName: pageName(targetId, fileId),
                        blockId, fieldName: name, drawId,
                        opcode: String(block.opcode ?? ''),
                        before, after,
                        skip: klass.rename ? i18nT('此为{p}，如需修改名称请使用「重命名」', {p: i18nT(RENAME_LABEL[klass.rename])}) : undefined,
                        rename: klass.rename,
                        variableId: field?.id ? String(field.id) : undefined
                    });
                }
            }
        }

        if (kinds.has('comment')) {
            const comments: Record<string, Any> = target.comments ?? {};
            for (const commentId of Object.keys(comments)) {
                const comment = comments[commentId];
                const before = String(comment?.text ?? '');
                const after = replaceIn(before, q);
                if (after === null || after === before) {
                    continue;
                }
                const fileId = comment?.blockId ? fileOf(blocks, targetId, String(comment.blockId)) : '';
                if (wantFile && onlyFile && fileId && fileId !== onlyFile) {
                    continue;
                }
                push({
                    key: `c:${targetId}:${commentId}`,
                    kind: 'comment',
                    targetId, targetName, sceneName,
                    fileId, fileName: pageName(targetId, fileId),
                    commentId, blockId: comment?.blockId ? String(comment.blockId) : undefined,
                    opcode: '',
                    before, after,
                    /*
                     * 注释里可以嵌积木（```blocks 围栏里是一段 XML，见
                     * blocks/comments/content.ts）。按字符串改会改到 XML 里去，轻则
                     * 积木换了个样，重则整条注释打不开，所以这种一概不动。
                     */
                    skip: before.includes('```blocks') ? i18nT('该注释中嵌有积木，不予修改') : undefined
                });
            }
        }
    }
    return {hits, hidden, ms: performance.now() - t0, targets: targets.length};
};

/** 一次查找里撞上的「其实你想改名」。 */
export interface RenameHint {
    kind: RenameKind;
    name: string;
    targetId: string;
    targetName: string;
    variableId?: string;
    count: number;
}

/**
 * 把命中的名字字段收成几条提示。
 *
 * 同一个变量在一个角色里用三百次是常事，提示只说「变量『血量』有 300 处」，而不是
 * 三百行一模一样的话。
 * @param hits 找出来的条目。
 * @return 每个名字一条。
 */
export const renameHints = (hits: ValueHit[]): RenameHint[] => {
    const out = new Map<string, RenameHint>();
    for (const hit of hits) {
        if (!hit.rename) {
            continue;
        }
        const key = `${hit.rename}:${hit.variableId ?? `${hit.targetId}:${hit.before}`}`;
        const got = out.get(key);
        if (got) {
            got.count += 1;
            continue;
        }
        out.set(key, {
            kind: hit.rename, name: hit.before, targetId: hit.targetId, targetName: hit.targetName,
            variableId: hit.variableId, count: 1
        });
    }
    return [...out.values()];
};

/** 这条命中所属的角色还在不在（面板开着的时候作品可能被换掉了）。 */
export const hitTargetAlive = (hit: ValueHit): boolean => Boolean(targetById(hit.targetId));
