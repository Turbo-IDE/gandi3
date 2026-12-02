import {engine, targetById} from '@/vm/engine';
import {currentFileOf} from '@/files/currentFile';
import {SHAPE_LABEL, blockMeta, shapesFit} from './blockMeta';
import {buildNewBlock, lossesOf, normalizeXml, type Capture} from './blockBuild';
import {MAX_ROWS, fileOf, nameOf, pageName, sceneNamer, scopeTargets, type ReplaceScope} from './valueMatch';
import {
    inputSlotKey, parseWellXml, slotKey, stateOfSlot,
    type BlockWellValue, type SlotState
} from './wellValue';
import {t} from '@/i18n';

/**
 * 积木替换的「找」那一半：按 opcode 加坑里那些槽，在 VM 数据上找出要换掉的积木。
 *
 * 和值替换（`valueMatch.ts`）同一条路 —— 跑 `target.blocks._blocks`，不依赖画出来的
 * 积木，所以没打开过的角色一样找得到。**只算不改**，算出来的每一条都带着「改完长什么
 * 样」和「会丢掉什么」，面板把两头都画成真积木让人确认。
 *
 * ## 比的是什么
 *
 *  1. **opcode 相等**。形状、参数个数这些都由 opcode 决定，比它就够了。
 *  2. **坑里每个字段槽**按它的状态判：`就这个值` 要一模一样；`任意` 什么都算；
 *     `任意①` 什么都算并把它记下来。一格里插着报告块时，`任意①` 记的是**整棵子树**，
 *     不是一个字符串 —— `移动 (任意①) 步` → `滑行到 x: (①)` 要的就是这个。
 *  3. **坑里插着真积木的那一格**默认当「这一格必须也插着积木、内容不限」，同样可以被
 *     记住（设计文档第 2 节）。
 *  4. **不在坑里出现的东西一概不参与** —— 下半截接了什么、肚子里有什么都不看。它们在
 *     替换时从旧积木身上原样接回去。
 *
 * ## 拦下来的
 *
 * 自制积木的调用（`procedures_call`）不参与积木替换：换 proccode 是改**定义**，不是
 * 替换，改了只会指到一个不存在的自制积木上。和值替换拦改名是同一套做法 —— 拦下来，
 * 并且说清楚该去哪。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/* --- 把坑里那段 XML 读成一组条件 --------------------------------------------- */

/** 一个字段上的条件。 */
interface FieldCond {
    /** 空串 = 这个字段直接长在积木上（下拉）；否则是这个输入里那颗影子上的。 */
    input: string;
    fieldName: string;
    /** 坑里写着的值，`就这个值` 时拿它比。 */
    text: string;
    state: SlotState;
}

/** 一格里插着真积木时，那一格的条件。 */
interface InputCond {
    input: string;
    state: SlotState;
    /** `就这一块` 时拿它比（已经规范化）。 */
    xml: string;
}

export interface BlockPattern {
    opcode: string;
    /** 自制返回值积木等按 proccode 区分不同定义的积木（#650）。 */
    proccode?: string;
    fields: FieldCond[];
    inputs: InputCond[];
}

const kids = (el: Element, tag: string): Element[] =>
    [...el.children].filter(c => c.tagName.toLowerCase() === tag);

/**
 * 「找什么」坑里那段 XML → 一组条件。
 *
 * 只读**最外面那一块**：它自己的字段，加上它每一格里装着的东西。再往里（一格里插着的
 * 报告块自己的槽）不读 —— 那一格整个算一个槽，见 `wellValue` 文件头。
 * @param value 坑里的内容。
 * @return 条件；坑是空的或者 XML 坏了就是 null。
 */
export const patternOf = (value: BlockWellValue | null): BlockPattern | null => {
    const root = value ? parseWellXml(value.xml) : null;
    if (!value || !root) {
        return null;
    }
    const fields: FieldCond[] = [];
    const inputs: InputCond[] = [];
    for (const field of kids(root, 'field')) {
        const name = field.getAttribute('name');
        if (name) {
            fields.push({
                input: '',
                fieldName: name,
                text: field.textContent ?? '',
                state: stateOfSlot(value, {key: slotKey('', name), kind: 'field'}, 'find')
            });
        }
    }
    for (const holder of [...root.children]) {
        if (holder.tagName.toLowerCase() !== 'value') {
            continue;
        }
        const name = holder.getAttribute('name');
        if (!name) {
            continue;
        }
        const real = kids(holder, 'block')[0];
        if (real) {
            inputs.push({
                input: name,
                state: stateOfSlot(value, {key: inputSlotKey('', name), kind: 'input'}, 'find'),
                xml: normalizeXml(new XMLSerializer().serializeToString(real))
            });
            continue;
        }
        const shadow = kids(holder, 'shadow')[0];
        for (const field of kids(shadow ?? holder, 'field')) {
            const fieldName = field.getAttribute('name');
            if (fieldName) {
                fields.push({
                    input: name,
                    fieldName,
                    text: field.textContent ?? '',
                    state: stateOfSlot(value, {key: slotKey(`/${name}`, fieldName), kind: 'field'}, 'find')
                });
            }
        }
    }
    const opcode = root.getAttribute('type') ?? '';
    const mut = kids(root, 'mutation')[0];
    const proccode = opcode === 'procedures_call_with_return' ? (mut?.getAttribute('proccode') ?? undefined) : undefined;
    return {opcode, ...(proccode !== undefined ? {proccode} : {}), fields, inputs};
};

/* --- 拦下来的那些 --------------------------------------------------------- */

/** 自制积木那一家子：它们的 proccode 是「哪一个自制积木」的键，不是一个值。 */
const PROCEDURE_OPCODES = new Set([
    'procedures_call', 'procedures_definition', 'procedures_prototype', 'procedures_declaration'
]);

export interface PlanCheck {
    /** 不为空 = 这次不能替换：按钮禁用，把这句话写出来。 */
    error?: string;
    findOpcode: string;
    toOpcode: string;
}

/**
 * 这两个坑能不能拿来替换。
 *
 * 形状必须兼容（设计文档第 5 节）：堆叠块 ↔ 堆叠块、报告块 ↔ 报告块、布尔块 ↔ 布尔块、
 * 帽子块 ↔ 帽子块。对不上的话新积木根本接不进旧积木待的那个位置，不是「换完有点怪」，
 * 是接不上去。
 * @param find 「找什么」坑里的内容。
 * @param to 「换成」坑里的内容。
 * @return 不能替换时带着原因。
 */
export const checkPlan = (find: BlockWellValue | null, to: BlockWellValue | null): PlanCheck => {
    const a = patternOf(find);
    const b = patternOf(to);
    const out: PlanCheck = {findOpcode: a?.opcode ?? '', toOpcode: b?.opcode ?? ''};
    if (!a || !b) {
        out.error = t('两个坑中均需放入积木');
        return out;
    }
    for (const opcode of [a.opcode, b.opcode]) {
        if (PROCEDURE_OPCODES.has(opcode)) {
            out.error = t('自制积木不参与积木替换：修改名称属于修改定义，而非替换。') +
                t('右键该积木，选择「编辑」修改定义，所有调用将同步更新');
            return out;
        }
    }
    const ma = blockMeta(a.opcode, find?.xml);
    const mb = blockMeta(b.opcode, to?.xml);
    if (!ma || !mb) {
        out.error = t('其中一个积木当前无法显示（所用扩展可能未安装），无法安全替换');
        return out;
    }
    if (!shapesFit(ma.shape, mb.shape)) {
        out.error = t('两个积木形状不同（{p} → {p2}），无法连接', {p: t(SHAPE_LABEL[ma.shape]), p2: t(SHAPE_LABEL[mb.shape])});
        return out;
    }
    return out;
};

/* --- 找 ------------------------------------------------------------------ */

export interface BlockQuery {
    find: BlockWellValue | null;
    to: BlockWellValue | null;
    scope: ReplaceScope;
}

export interface BlockHit {
    /** 列表的 key，也是勾选状态的键。 */
    key: string;
    targetId: string;
    targetName: string;
    sceneName: string;
    fileId: string;
    fileName: string;
    /** 被换掉的那块。 */
    blockId: string;
    opcode: string;
    /** 换上去的那一块的 XML（还没接下半截和肚子）。 */
    afterXml: string;
    /** 会丢掉的东西，逐条。 */
    losses: string[];
    /** 造块时没能照办的事。 */
    notes: string[];
    /** 不为空 = 这一条不改，这是原因。 */
    skip?: string;
}

export interface BlockFindResult {
    hits: BlockHit[];
    /** 命中了但没列出来的处数 —— 这些**不会**被改。 */
    hidden: number;
    ms: number;
    targets: number;
}

/** 一格里现在装着谁（影子被报告块盖住时给的是报告块）。 */
const occupantOf = (block: Any, input: string): string | null => {
    const slot = block?.inputs?.[input];
    return slot?.block ? String(slot.block) : null;
};

/**
 * 这块积木合不合这一组条件；合的话顺手把该记的记下来。
 * @param blocks 这个角色的全部积木。
 * @param block 候选。
 * @param pattern 条件。
 * @param targetId 它属于哪个角色 —— 记住整棵子树时要从那儿导 XML。
 * @return 记住的东西（按编号），不合就是 null。
 */
const matchOne = (
    blocks: Record<string, Any>, block: Any, pattern: BlockPattern, targetId: string
): Record<number, Capture> | null => {
    if (!block || block.shadow || String(block.opcode ?? '') !== pattern.opcode) {
        return null;
    }
    if (pattern.proccode !== undefined && String(block.mutation?.proccode ?? '') !== pattern.proccode) {
        return null;
    }
    const caught: Record<number, Capture> = {};

    for (const cond of pattern.fields) {
        if (cond.input === '') {
            const value = String(block.fields?.[cond.fieldName]?.value ?? '');
            if (cond.state.mode === 'exact' && value !== cond.text) {
                return null;
            }
            if (cond.state.mode === 'capture' && cond.state.group) {
                caught[cond.state.group] = {kind: 'value', value};
            }
            continue;
        }
        const occupant = occupantOf(block, cond.input);
        const inner = occupant ? blocks[occupant] : null;
        const plugged = Boolean(inner && !inner.shadow);
        if (cond.state.mode === 'exact') {
            // 一格里插着报告块时就没有「那个值」了 —— 看得见的是那块积木。
            if (!inner || plugged || String(inner.fields?.[cond.fieldName]?.value ?? '') !== cond.text) {
                return null;
            }
            continue;
        }
        if (cond.state.mode === 'capture' && cond.state.group) {
            /*
             * 记住的可能是一个值，也可能是**整棵子树**。
             *
             * `移动 (任意①) 步` 要同时认得 `移动 (10) 步` 和 `移动 (x坐标) 步`：前者记
             * 一个 10，后者记下整块 `x坐标`，右边 `滑行到 x: (①)` 两种都接得住。
             */
            if (plugged && inner) {
                caught[cond.state.group] = {
                    kind: 'block',
                    xml: xmlOfSubtree(targetId, String(inner.id)),
                    opcode: String(inner.opcode ?? '')
                };
            } else {
                caught[cond.state.group] = {
                    kind: 'value',
                    value: String(inner?.fields?.[cond.fieldName]?.value ?? '')
                };
            }
        }
    }

    for (const cond of pattern.inputs) {
        const occupant = occupantOf(block, cond.input);
        const inner = occupant ? blocks[occupant] : null;
        if (!inner || inner.shadow) {
            // 「任意积木」「就这一块」「记住它」都要求这一格真的插着积木。
            return null;
        }
        if (cond.state.mode === 'exact' &&
            normalizeXml(xmlOfSubtree(targetId, String(inner.id))) !== cond.xml) {
            return null;
        }
        if (cond.state.mode === 'capture' && cond.state.group) {
            caught[cond.state.group] = {
                kind: 'block',
                xml: xmlOfSubtree(targetId, String(inner.id)),
                opcode: String(inner.opcode ?? '')
            };
        }
    }
    return caught;
};

/** 一棵子树导成 XML；导不出来给空串。 */
const xmlOfSubtree = (targetId: string, blockId: string): string => {
    try {
        return String(targetById(targetId)?.blocks?.blockToXML?.(blockId) ?? '');
    } catch {
        return '';
    }
};

/** 「换成」那侧真的用到了哪几个编号。没被用到的记了也白记。 */
const refsUsed = (value: BlockWellValue | null): Set<number> => {
    const out = new Set<number>();
    for (const state of Object.values(value?.slots ?? {})) {
        if (state.mode === 'ref' && state.group) {
            out.add(state.group);
        }
    }
    return out;
};

/** 「找什么」那侧每个编号记的是哪一格 —— 算「会丢掉什么」时要知道哪几格被接走了。 */
const groupInputs = (pattern: BlockPattern): Map<number, string> => {
    const out = new Map<number, string>();
    for (const cond of pattern.fields) {
        if (cond.state.mode === 'capture' && cond.state.group && cond.input) {
            out.set(cond.state.group, cond.input);
        }
    }
    for (const cond of pattern.inputs) {
        if (cond.state.mode === 'capture' && cond.state.group) {
            out.set(cond.state.group, cond.input);
        }
    }
    return out;
};

/** 「换成」那块积木上引用着哪些变量 / 广播的 id —— 换到别的角色去时得先看那边有没有。 */
const NAMED_FIELDS = new Set(['VARIABLE', 'LIST', 'BROADCAST_OPTION', 'BROADCAST_INPUT']);
const namedRefs = (value: BlockWellValue | null): Array<{id: string; name: string}> => {
    const root = value ? parseWellXml(value.xml) : null;
    const out: Array<{id: string; name: string}> = [];
    if (!root) {
        return out;
    }
    for (const field of [...root.querySelectorAll('field')]) {
        const id = field.getAttribute('id');
        if (id && NAMED_FIELDS.has(field.getAttribute('name') ?? '')) {
            out.push({id, name: field.textContent ?? ''});
        }
    }
    return out;
};

/** 这个角色（或者它的舞台）认不认得这些变量 / 广播。 */
const missingNamed = (target: Any, refs: Array<{id: string; name: string}>): string | null => {
    if (!refs.length) {
        return null;
    }
    const runtime = (engine.vm as Any)?.runtime;
    const stage = runtime?.getStageForTarget?.(target) ?? runtime?.getTargetForStage?.();
    for (const ref of refs) {
        if (!target?.variables?.[ref.id] && !stage?.variables?.[ref.id]) {
            return t('该角色中没有「{name}」', {name: ref.name});
        }
    }
    return null;
};

/**
 * 找出这次查找命中的所有积木。
 * @param q 查找条件。
 * @return 命中的条目（含不改的那些，它们带着 skip 原因）。
 */
export const findBlocks = (q: BlockQuery): BlockFindResult => {
    const t0 = performance.now();
    const hits: BlockHit[] = [];
    let hidden = 0;
    const targets = scopeTargets(q.scope);
    const pattern = patternOf(q.find);
    const check = checkPlan(q.find, q.to);
    if (!pattern || !q.to) {
        return {hits, hidden, ms: 0, targets: targets.length};
    }
    const sceneOf = sceneNamer();
    const wantFile = q.scope === 'file';
    const used = refsUsed(q.to);
    const byGroup = groupInputs(pattern);
    const refs = namedRefs(q.to);
    const oldMeta = blockMeta(pattern.opcode, q.find?.xml);
    const newMeta = blockMeta(check.toOpcode, q.to?.xml);
    // 如果「换成」的是本角色自制返回值积木，跨角色替换时检查目标角色是否有对应定义（#650）。
    const toRoot = parseWellXml(q.to.xml);
    const toMut = toRoot && check.toOpcode === 'procedures_call_with_return' ? kids(toRoot, 'mutation')[0] : null;
    const localReturnProc = toMut && toMut.getAttribute('isglobal') !== 'true'
        ? (toMut.getAttribute('proccode') ?? '')
        : '';
    // 哪几格的内容被「引用①」接走了 —— 这些不算丢。记了没人用的编号不算。
    const carried = new Set<string>();
    for (const [group, input] of byGroup) {
        if (used.has(group)) {
            carried.add(input);
        }
    }

    for (const target of targets) {
        const targetId: string = target.id;
        const blocks: Record<string, Any> = target.blocks?._blocks ?? {};
        const targetName = nameOf(target);
        const sceneName = sceneOf(target);
        const onlyFile = wantFile ? currentFileOf(targetId) : '';
        const noVar = missingNamed(target, refs);
        const noProc = localReturnProc && !Object.values(blocks).some(
            (b: Any) => b?.opcode === 'procedures_prototype' && String(b?.mutation?.proccode ?? '') === localReturnProc
        )
            ? t('该角色中没有自制积木「{name}」', {name: localReturnProc})
            : null;
        // 记一份「这个角色里哪些块命中了」，好把套在里面的那些挑出来。
        const matched = new Map<string, Record<number, Capture>>();

        for (const blockId of Object.keys(blocks)) {
            const block = blocks[blockId];
            if (!block || block.shadow) {
                continue;
            }
            const caught = matchOne(blocks, block, pattern, targetId);
            if (caught) {
                matched.set(blockId, caught);
            }
        }

        for (const [blockId, caught] of matched) {
            const block = blocks[blockId];
            const fileId = fileOf(blocks, targetId, blockId);
            if (wantFile && onlyFile && fileId && fileId !== onlyFile) {
                continue;
            }
            if (hits.length >= MAX_ROWS) {
                hidden += 1;
                continue;
            }
            const built = buildNewBlock(q.to, caught);
            const hit: BlockHit = {
                key: `b:${targetId}:${blockId}`,
                targetId, targetName, sceneName,
                fileId, fileName: pageName(targetId, fileId),
                blockId,
                opcode: String(block.opcode ?? ''),
                afterXml: built?.xml ?? '',
                losses: lossesOf({blocks, block, oldMeta, newMeta, carried}),
                notes: built?.notes ?? []
            };
            if (check.error) {
                hit.skip = check.error;
            }
            if (!hit.skip && noVar) {
                hit.skip = noVar;
            }
            if (!hit.skip && noProc) {
                hit.skip = noProc;
            }
            if (!hit.skip && !built) {
                hit.skip = t('无法读取「换成」中的积木');
            }
            hits.push(hit);
        }
    }
    return {hits, hidden, ms: performance.now() - t0, targets: targets.length};
};

/** 一块积木连同塞在槽里的子积木，把它们的 id 记进 seen（影子不算；嵌套命中不重复数）。 */
const collectSlots = (
    blocks: Record<string, Any>, id: string, skip: Set<string>, seen: Set<string>, prefix: string
): void => {
    const block = blocks[id];
    if (!block || block.shadow) {
        return;
    }
    seen.add(prefix + id);
    for (const [name, input] of Object.entries(block.inputs ?? {}) as Array<[string, Any]>) {
        if (!skip.has(name) && input?.block) {
            collectSlots(blocks, String(input.block), new Set(), seen, prefix);
        }
    }
};

export interface DeletePlan {
    /** 删得了的命中。 */
    hits: BlockHit[];
    /** 这些命中一共删掉几块（含槽里的子积木；C 形积木的肚子和下半截留着，不算）。 */
    blocks: number;
    /** 删不了的处数：帽子块、用到的扩展没装。 */
    skipped: number;
}

/**
 * 这些命中里哪些删得了、会删几块。只看 VM 数据，不改任何东西。
 * @param hits 命中。
 * @return 删得了的、块数、删不了的处数。
 */
export const planDelete = (hits: BlockHit[]): DeletePlan => {
    const out: DeletePlan = {hits: [], blocks: 0, skipped: 0};
    const seen = new Set<string>();
    for (const hit of hits) {
        const meta = blockMeta(hit.opcode);
        const blocks: Record<string, Any> = targetById(hit.targetId)?.blocks?._blocks ?? {};
        if (!meta || meta.shape === 'hat' || !blocks[hit.blockId]) {
            out.skipped += 1;
            continue;
        }
        out.hits.push(hit);
        collectSlots(blocks, hit.blockId, new Set(meta.statementInputs), seen, `${hit.targetId}:`);
    }
    out.blocks = seen.size;
    return out;
};

/** 画「现在」那一块用的 XML —— 从 VM 现导一份。 */
export const beforeXmlOf = (hit: BlockHit): string => xmlOfSubtree(hit.targetId, hit.blockId);

