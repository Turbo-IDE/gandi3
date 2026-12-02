import {compileDsl, type Schema, type VariableBinding} from '@/dsl/compiler';
import {parseWithSchema} from '@/dsl/extensionNeeds';
import {installExtensionsForDsl, runtimeSchema} from '@/dsl/runtimeSchema';
import {toast} from '@/ui/toast';
import {engine, targetById} from '@/vm/engine';
import {canEdit as canEditCollab} from '@/collab/session';
import type {VmComment} from '@/dsl/blocks';
import {t} from '@/i18n';
import coreSchema from '@/dsl/core-schema.json';
import {procedureContext} from '@/dsl/procedureContext';
import {createOperation, type OperationContext} from '@/agent/operation';
import type {Diagnostic} from '@/dsl/parser';
import {moreDataTypesIds} from '@/dsl/sugar/moreDataTypes';
import {freeShift, unionOf, type Rect} from './placement';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 编译没过：带着原始诊断，界面可以挑第一条显示，也可以整段交给快捷添加去改。 */
export class DslInsertError extends Error {
    constructor(message: string, readonly diagnostics: Diagnostic[]) {
        super(message);
        this.name = 'DslInsertError';
    }
}

export interface InsertOptions {
    /** 贴进来的脚本压住已有脚本时往下让开（粘贴用；快捷添加就放在指针上）。 */
    avoidOverlap?: boolean;
    /** 整组的左上角对准落点（粘贴用）；不设就是每串脚本按自己的 @at / 自动排布位置相对落点摆。 */
    anchor?: boolean;
    /** 插入后选中所有新脚本（要有批量选择插件）；否则只选第一串。 */
    selectAll?: boolean;
}

/** 一串积木（连同下面接着的）在工作区里占的矩形。 */
const rectOf = (block: Any): Rect | null => {
    try {
        const xy = block.getRelativeToSurfaceXY();
        const size = block.getHeightWidth?.();
        return {x: xy.x, y: xy.y, w: Number(size?.width) || 0, h: Number(size?.height) || 0};
    } catch { return null; }
};

/**
 * 贴进来的 define 在作品里已经有同名同作用域的定义：丢掉贴来的这一份，保留已有的。
 *
 * 编译器让同一段里的调用沿用已有定义的参数 id，所以调用块天然绑在已有的定义上；这里只需要
 * 把新编出来的那条定义脚本（定义块、原型、体内全部积木、挂在它们上的注释）从结果里摘掉，
 * 不然工作区里会出现第二个同名定义。返回被跳过的 proccode。
 */
export const dropExistingDefinitions = (blocks: Record<string, Any>, comments: Record<string, Any> | null | undefined,
    existing: Record<string, Any>): string[] => {
    const keyOf = (mutation: Any): string =>
        `${mutation?.isglobal === true || mutation?.isglobal === 'true' ? 'global' : 'local'}:${mutation?.proccode}`;
    const known = new Set<string>();
    for (const block of Object.values(existing)) {
        if (block.opcode === 'procedures_prototype') known.add(keyOf(block.mutation));
    }
    const skipped: string[] = [];
    for (const proto of Object.values(blocks).filter(block => block.opcode === 'procedures_prototype')) {
        if (!known.has(keyOf(proto.mutation))) continue;
        const def = Object.values(blocks).find(block => block.inputs?.custom_block?.block === proto.id);
        if (!def) continue;
        const doomed = new Set<string>();
        const pending: Array<string | null | undefined> = [def.id];
        while (pending.length) {
            const id = pending.pop();
            if (!id || doomed.has(id) || !blocks[id]) continue;
            doomed.add(id);
            pending.push(blocks[id].next);
            for (const input of Object.values(blocks[id].inputs ?? {}) as Any[]) pending.push(input.block, input.shadow);
        }
        for (const id of doomed) delete blocks[id];
        for (const [id, comment] of Object.entries(comments ?? {})) {
            if (comment.blockId && doomed.has(comment.blockId)) delete comments![id];
        }
        skipped.push(String(proto.mutation?.proccode));
    }
    return skipped;
};

/**
 * 没装「高级数据结构」时，对象糖（`o = {a: 1}`、`o.a += 1`、`new Set()`）在解析阶段就报 E_JS_EXPR 之类，
 * 看不出缺的是扩展。贴进来的文本里有这类写法且作品里确实没装，就换成一条说清楚的 E_MDT_MISSING。
 */
const mdtMissing = (source: string, schema: Schema, diagnostics: Diagnostic[]): Diagnostic | null => {
    const first = diagnostics[0];
    if (!first || first.code === 'E_MDT_MISSING' || moreDataTypesIds(schema as never).length > 0) return null;
    const objectSugar = /(?:^|[^\w$.])[\p{L}_$][\p{L}\p{N}_$]*\.[\p{L}_$][\p{L}\p{N}_$]*\s*(?:[-+*/%]?=)(?!=)|=\s*\{\s*[\p{L}"'\w]+\s*:|\bnew\s+(?:Set|Map)\b|\btypeof\b/u;
    if (!objectSugar.test(source)) return null;
    return {code: 'E_MDT_MISSING', message: t('这份代码使用了「高级数据结构」语法，但作品中尚未安装该扩展'),
        fix: t('请先在扩展库中安装「高级数据结构」'), line: first.line, column: first.column, severity: 'error'};
};

/** 场景表：gandiScene 的场景名在编译时解析成场景 id（和写文件同一份语义）。 */
const sceneMenus = (vm: Any): {scenes: Array<{id: string; name: string}>} | undefined => {
    try {
        const list: Any[] = vm.getScenes?.() ?? [];
        return list.length ? {scenes: list.map(scene => ({id: String(scene.id), name: String(scene.name)}))} : undefined;
    } catch { return undefined; }
};

/**
 * A failed parse is ordinary clipboard text; a valid call is a DSL paste candidate.
 * Parsed against the project's schema (the same entry as the write pre-check): with the data-structure extension installed,
 * `o.a = 1` / `typeof o` / `new Set()` are valid DSL, and without the schema they would be mistaken for plain text.
 */
export const isDsl = (source: string): boolean => {
    if (!source.trim()) return false;
    const parsed = parseWithSchema(source, runtimeSchema() as never);
    return !parsed.diagnostics.length && (parsed.scripts.some(script => script.length > 0) || parsed.notes.length > 0);
};

/** Keep incomplete DSL in the quick-add editor so a diagnostic can be shown. */
export const resemblesDsl = (source: string): boolean =>
    /^\s*(?:@(?:at|note|warp|global|reporter|boolean|collapsed|id|size|color|locked)\b|const\s+[^=]+\s*=\s*(?:stage|sprite)\.(?:variable|list)\s*\(|const\s+[^=]+\s*=\s*broadcast\s*\(|call\s*\[\s*["']|(?:[\p{L}\p{N}_$]+\.[\p{L}\p{N}_$]+|define|frame)\s*\()/mu.test(source);

const bindings = (target: Any): Record<string, VariableBinding> => {
    const result: Record<string, VariableBinding> = Object.create(null);
    for (const [id, variable] of Object.entries(target?.variables ?? {}) as Array<[string, Any]>) {
        if (variable?.type === '' || variable?.type === 'list') {
            const name = String(variable.name);
            const entry = {id, type: variable.type === 'list' ? 'list' : 'variable'} as const;
            const prior = result[name];
            result[name] = prior ? [...(Array.isArray(prior) ? prior : [prior as typeof entry]), entry] : entry;
        }
    }
    return result;
};

const commentXml = (comment: VmComment): string => {
    const el = document.createElement('comment');
    el.setAttribute('id', comment.id);
    el.setAttribute('x', String(comment.x));
    el.setAttribute('y', String(comment.y));
    el.setAttribute('w', String(comment.width));
    el.setAttribute('h', String(comment.height));
    el.setAttribute('pinned', String(comment.blockId !== null));
    el.setAttribute('minimized', String(comment.minimized));
    el.textContent = comment.text;
    return el.outerHTML;
};

/**
 * 贴进来的 DSL 用到还没装的扩展：按扩展 id 去扩展库找、装上（schema 这时才有那些积木）。
 * 扩展库里找不到的，直接报出来，不插入。
 */
export const prepareDslExtensions = async (source: string, context?: OperationContext): Promise<void> => {
    const fix = await installExtensionsForDsl(source, context);
    if (fix.needsDataStructures?.length) {
        throw new Error(t('这段代码使用了「高级数据结构」的写法（{names}），但作品尚未安装该扩展', {names: fix.needsDataStructures.join('、')}));
    }
    if (fix.notFound.length) {
        throw new Error(t('扩展库中找不到 DSL 使用的扩展：{ids}', {ids: fix.notFound.join('、')}));
    }
    if (fix.installed.length) toast.success(t('已安装扩展：{ids}', {ids: fix.installed.join('、')}));
};

/** Compile first, then import via Blockly so its change listener owns VM and page syncing. */
export const insertDsl = async (ws: Any, source: string, x: number, y: number,
    options: InsertOptions = {}): Promise<Any[]> => {
    const context = createOperation();
    try { return await insertInContext(ws, source, x, y, context, options); }
    finally { context.dispose(); }
};

const insertInContext = async (ws: Any, source: string, x: number, y: number, context: OperationContext,
    options: InsertOptions): Promise<Any[]> => {
    const Blockly = (window as Any).Blockly;
    const target = targetById(ws?.documentId);
    if (!Blockly || !target || ws.isFlyout || ws.options?.readOnly || !canEditCollab('edit.blocks')) {
        throw new Error(t('工作区不可用'));
    }
    context.check();
    await prepareDslExtensions(source, context);
    context.check();
    if (targetById(ws?.documentId) !== target || ws.disposed || ws.isFlyout || ws.options?.readOnly ||
        !canEditCollab('edit.blocks')) throw new Error(t('工作区不可用'));
    // loadBlockly clears Blocks.defaultToolbox for the single shared palette.
    // Its saved XML still describes the menu/number shadows needed by DSL literals.
    const schema: Schema = runtimeSchema();
    const runtime = engine.vm.runtime as Any;
    const stage = runtime.getStageForTarget?.(target) ?? runtime.getEditingStage?.() ?? runtime.getTargetForStage();
    const broadcasts: Record<string, string> = Object.create(null);
    for (const t of [stage, target]) {
        for (const [id, variable] of Object.entries(t?.variables ?? {}) as Array<[string, Any]>) {
            if (variable?.type === 'broadcast_msg') broadcasts[String(variable.name)] = id;
        }
    }
    const existingProcedures = procedureContext(target, runtime.targets);
    const result = compileDsl(source, {schema, procedureBlocks: existingProcedures,
        variables: {self: target === stage ? {} : bindings(target), stage: bindings(stage)}, broadcasts,
        sceneMenus: sceneMenus(engine.vm)});
    if (result.diagnostics.length || !result.blocks) {
        const sugar = mdtMissing(source, schema, result.diagnostics);
        if (sugar) throw new DslInsertError(`${sugar.line}:${sugar.column} ${sugar.code}: ${sugar.message} (${sugar.fix})`, [sugar]);
        throw new DslInsertError(result.diagnostics.map(d => `${d.line}:${d.column} ${d.code}: ${d.message}` +
            (d.fix ? ` (${d.fix})` : '')).join('\n') || t('DSL 没有可插入的积木'), result.diagnostics);
    }
    // 同名定义已存在：跳过贴来的那份，保留已有的
    const skippedDefinitions = dropExistingDefinitions(result.blocks, result.comments, existingProcedures);
    for (const code of skippedDefinitions) toast.info(t('自制积木「{code}」已存在，已跳过', {code}));
    // 不阻断的警告：插进去之前提一次（第一条原文，其余只报个数）。
    // 普通注释（// 和 /* */）不进积木是预期：粘贴来的代码里它们是写给人看的说明，不值得提醒。
    const warnings = result.warnings.filter(warning => warning.code !== 'W_COMMENT_DROPPED');
    if (warnings.length) {
        toast.warn(t('积木有 {count} 条警告：{message}', {count: warnings.length, message: warnings[0].message}));
    }
    // The VM serializer only emits Blockly's variabletype attribute when it is
    // present on the field. A new broadcast/list otherwise imports as a scalar.
    const fullSchema: Schema = {...coreSchema as Schema, ...schema};
    for (const block of Object.values(result.blocks)) {
        for (const [name, field] of Object.entries(block.fields)) {
            const type = fullSchema[block.opcode]?.fields[name]?.variableType;
            if (type) field.variableType = type === 'broadcast' ? 'broadcast_msg' : type === 'variable' ? '' : type;
        }
    }
    const roots = Object.values(result.blocks).filter(block => !block.shadow && block.topLevel);
    const notes = Object.values(result.comments ?? {}).filter(comment => !comment.blockId);
    if (!roots.length && !notes.length && !skippedDefinitions.length) throw new Error(t('DSL 没有可插入的积木'));
    const comments = Object.fromEntries(Object.entries(result.comments ?? {}).map(([id, comment]) =>
        [id, {toXML: () => commentXml(comment)}]));
    const xml = roots.map(root => {
        // Serialize bounded next-chain segments against the compiled table, not live VM blocks.
        const serializer = Object.create(target.blocks);
        serializer._blocks = result.blocks;
        const pieces: string[] = serializer.blockToXMLPieces ? serializer.blockToXMLPieces(root.id, comments, 200) :
            [serializer.blockToXML(root.id, comments, result.blocks)];
        return pieces.map(serialized => {
            const dom = Blockly.Xml.textToDom(`<xml>${serialized}</xml>`);
            const block = dom.firstElementChild;
            if (!block || block.tagName.toLowerCase() !== 'block' || dom.querySelector('parsererror'))
                throw new Error(t('DSL 积木 XML 无效'));
            return block;
        });
    });
    const created: Any[] = [];
    const createdFrames: Any[] = [];
    context.check();
    if (targetById(ws?.documentId) !== target || !canEditCollab('edit.blocks')) throw new Error(t('工作区不可用'));
    const createdNotes: Any[] = [];
    const variables: Array<{owner: Any; id: string}> = [];
    Blockly.Events.setGroup(true);
    try {
        for (const entry of result.createdVariables) {
            const owner = entry.scope === 'stage' ? stage : target;
            if (!owner) throw new Error(t('变量所在的舞台不可用'));
            owner.createVariable(entry.id, entry.name, entry.type, false);
            variables.push({owner, id: entry.id});
            if (entry.value !== null) owner.variables[entry.id].value = entry.value;
            if (ws.createVariable && !ws.getVariableById?.(entry.id)) {
                Blockly.Events.disable?.();
                try { ws.createVariable(entry.name, entry.type, entry.id, entry.scope === 'sprite'); }
                finally { Blockly.Events.enable?.(); }
            }
        }
        for (const [name, id] of Object.entries(result.createdBroadcasts)) {
            if (!stage) throw new Error(t('广播所在的舞台不可用'));
            stage.createVariable(id, name, 'broadcast_msg', false);
            variables.push({owner: stage, id});
            if (ws.createVariable && !ws.getVariableById?.(id)) {
                Blockly.Events.disable?.();
                try { ws.createVariable(name, 'broadcast_msg', id, false); }
                finally { Blockly.Events.enable?.(); }
            }
        }
        for (const [index, elements] of xml.entries()) {
            const block = Blockly.Xml.domToBlock(elements[0], ws);
            created.push(block);
            let tail = block;
            for (const element of elements.slice(1)) {
                const continuation = Blockly.Xml.domToBlock(element, ws);
                let last = tail;
                while (last.getNextBlock?.()) last = last.getNextBlock();
                if (!last.nextConnection || !continuation.previousConnection) {
                    continuation.dispose?.(false);
                    throw new Error(t('DSL 积木 XML 无效'));
                }
                last.nextConnection.connect(continuation.previousConnection);
                tail = continuation;
            }
            const position = block.getRelativeToSurfaceXY();
            const offsetX = roots[index].x ?? index * 48;
            const offsetY = roots[index].y ?? index * 64;
            block.moveBy(x + offsetX - position.x, y + offsetY - position.y);
        }
        if (options.anchor && created.length) {
            // 编译自动排布的第一串不在 (0, 0)：整组平移，让这一组的左上角正落在落点上（和积木库自己的粘贴一致）
            const box = unionOf(created.map(rectOf).filter((rect): rect is Rect => !!rect));
            if (box && (box.x !== x || box.y !== y)) {
                const dx = x - box.x;
                const dy = y - box.y;
                for (const block of created) block.moveBy(dx, dy);
                x += dx;
                y += dy;
            }
        }
        if (options.avoidOverlap && created.length) {
            // 整组一起让：脚本之间的相对排布是编译算好的，不能拆开
            const mine = new Set(created.map(block => block.id));
            const box = unionOf(created.map(rectOf).filter((rect): rect is Rect => !!rect));
            const occupied = ((ws.getTopBlocks?.(false) ?? []) as Any[]).filter(block => !mine.has(block.id))
                .map(rectOf).filter((rect): rect is Rect => !!rect && rect.w > 0 && rect.h > 0);
            const shift = box && occupied.length ? freeShift(box, occupied) : null;
            if (shift && (shift.dx || shift.dy)) {
                for (const block of created) block.moveBy(shift.dx, shift.dy);
                x += shift.dx;
                y += shift.dy;
            }
        }
        for (const frame of Object.values(result.frames ?? {})) {
            if (!ws.createFrame) throw new Error(t('工作区不可用'));
            const members = frame.blocks.map(id => {
                const index = roots.findIndex(root => root.id === id);
                return index < 0 ? null : created[index];
            }).filter(Boolean);
            const right = Math.max(...members.map(block => {
                const pos = block.getRelativeToSurfaceXY();
                return pos.x + (block.getHeightWidth?.().width ?? 280);
            }), x + frame.x);
            const bottom = Math.max(...members.map(block => {
                const pos = block.getRelativeToSurfaceXY();
                return pos.y + (block.getHeightWidth?.().height ?? 120);
            }), y + frame.y);
            const rectX = x + frame.x;
            const rectY = y + frame.y;
            createdFrames.push(ws.createFrame({id: frame.id, title: frame.title,
                blocks: members.map(block => block.id), x: rectX, y: rectY,
                width: Math.max(frame.width, right - rectX + 32),
                height: Math.max(frame.height, bottom - rectY + 32),
                color: frame.color, locked: frame.locked, isCollapsed: frame.collapsed}));
        }
        for (const note of notes) {
            if (!Blockly.Xml.domToWorkspace || !ws.getCommentById) throw new Error(t('工作区不可用'));
            const element = Blockly.Xml.textToDom(`<xml>${commentXml({...note,
                x: x + (note.x ?? 0), y: y + (note.y ?? 0)})}</xml>`);
            Blockly.Xml.domToWorkspace(element, ws);
            const created = ws.getCommentById(note.id);
            if (!created) throw new Error(t('DSL 注释导入失败'));
            createdNotes.push(created);
        }
    } catch (error) {
        for (const frame of createdFrames.reverse()) frame.dispose?.(true);
        for (const block of created.reverse()) block.dispose?.(false);
        for (const note of createdNotes.reverse()) note.dispose?.(false);
        for (const variable of variables.reverse()) {
            if (ws.getVariableById?.(variable.id)) ws.deleteVariableById?.(variable.id);
            variable.owner.deleteVariable(variable.id);
        }
        throw error;
    } finally {
        Blockly.Events.setGroup(false);
    }
    // 批量选择插件在就选中全部新脚本（立刻能整批拖走、Delete）；没有就选第一串
    const pick = options.selectAll ? Blockly.pickBlocks : null;
    if (typeof pick === 'function' && created.length) pick(created, ws);
    else created[0]?.select?.();
    // 这次新建了几个变量 / 列表 / 广播：撤销只撤积木，调用方据此提示一句
    return Object.assign(created, {declared: result.createdVariables.length + Object.keys(result.createdBroadcasts).length});
};
