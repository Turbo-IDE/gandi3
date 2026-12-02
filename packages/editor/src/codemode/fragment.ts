/** 积木栏片段只由真实 printer 生成；这里不维护另一份 opcode → 参数规则。 */
import {parse} from 'acorn';
import type {BlockTable, VmBlock} from '@/dsl/blocks';
import {type CompileOptions, type Schema} from '@/dsl/compiler';
import {parseDsl} from '@/dsl/parser';
import {compileSegment, splitSegments, type SegmentCompileOptions} from '@/dsl/segments';
import {dynamicShape} from '@/dsl/dynamic';
import coreSchema from '@/dsl/core-schema.json';
import {printDslWithRanges, type PrintContext, type PrintOptions} from '@/dsl/printer';

export interface CodeFragment {
    text: string; snippet: string; kind: 'statement' | 'expression' | 'hat'; opcode: string;
    /** Only the first, unambiguously empty stack body of the actual printer template. */
    wrapBody?: {start: number; end: number};
}
export interface Insertion {start: number; end: number; text: string; snippet: string}
// Acorn nodes are data. Iterative walks keep long stacks from using the JS call stack.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
 type Node = any;
const astOf = (text: string): Node => parse(text, {ecmaVersion: 2022});
const children = (node: Node): Node[] => Object.values(node).flatMap(value => Array.isArray(value) ? value : [value])
    .filter(value => value && typeof value === 'object' && typeof (value as Node).type === 'string') as Node[];
const escape = (text: string): string => text.replace(/[\\$}]/g, '\\$&');

/** 使用 printer 已经给出的语法标记 Tab 槽，不对默认值或参数次序作猜测。 */
const snippetFor = (text: string, literal?: {start: number; end: number}): string => {
    let ast: Node;
    try { ast = astOf(text); } catch { return escape(text) + '$0'; }
    const slots: Array<{start: number; end: number}> = [];
    const pending: Array<{node: Node; parent?: Node; key?: string}> = [{node: ast}];
    while (pending.length) {
        const {node, parent, key} = pending.pop()!;
        // Existing selected source is literal snippet text, never a new Tab parameter.
        if (literal && node.start >= literal.start && node.end <= literal.end) continue;
        if ((node.type === 'Literal' || (node.type === 'Identifier' && node.name === '_')) &&
            !(parent?.type === 'MemberExpression' && key === 'property') &&
            !(parent?.type === 'Property' && key === 'key')) slots.push({start: node.start, end: node.end});
        if (node.type === 'BlockStatement' && !node.body.length) slots.push({start: node.start + 1, end: node.end - 1});
        for (const [name, value] of Object.entries(node)) {
            for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === 'object' && typeof (child as Node).type === 'string') {
                pending.push({node: child, parent: node, key: name});
            }
        }
    }
    slots.sort((a, b) => a.start - b.start);
    let from = 0, out = '', index = 1;
    for (const slot of slots) {
        if (slot.start < from) continue;
        out += escape(text.slice(from, slot.start)) + `\${${index++}:${escape(text.slice(slot.start, slot.end))}}`;
        from = slot.end;
    }
    return out + escape(text.slice(from)) + '$0';
};
export const snippetOf = (text: string): string => snippetFor(text);

/** Locate only direct bodies of the printed root; never an empty lambda inside a reporter argument. */
const firstBody = (text: string): Node | null => {
    let ast: Node;
    try { ast = astOf(text); } catch { return null; }
    if (ast.body.length !== 1) return null;
    const root = ast.body[0];
    if (root.type === 'IfStatement') return root.consequent.type === 'BlockStatement' ? root.consequent : null;
    if (['WhileStatement', 'ForStatement', 'ForOfStatement'].includes(root.type)) {
        return root.body.type === 'BlockStatement' ? root.body : null;
    }
    const call = root.type === 'ExpressionStatement' && root.expression;
    if (call?.type !== 'CallExpression') return null;
    // Positional, named and compact variadic arguments are all printer-supported forms.
    const pending = [...call.arguments];
    const bodies: Node[] = [];
    while (pending.length) {
        const node = pending.pop();
        if (node?.type === 'ArrowFunctionExpression') {
            if (node.body.type === 'BlockStatement') bodies.push(node.body);
        } else if (node?.type === 'ObjectExpression') pending.push(...node.properties.map((property: Node) => property.value));
        else if (node?.type === 'ArrayExpression') pending.push(...node.elements);
    }
    return bodies.sort((a, b) => a.start - b.start)[0] ?? null;
};

/** DOM → VM 的结构映射，保留变量 field id / mutation，块 id 则全部换成本次临时名字。 */
export const blocksFromDom = (root: Element): {blocks: BlockTable; rootId: string} => {
    const blocks: BlockTable = Object.create(null);
    const ids = new Map<Element, string>();
    const todo = [root];
    while (todo.length) {
        const node = todo.pop()!;
        if (!['block', 'shadow'].includes(node.tagName.toLowerCase()) || ids.has(node)) continue;
        if (ids.size >= 1500) throw new Error('fragment-too-large');
        ids.set(node, `palette-fragment-${ids.size + 1}`);
        for (const holder of Array.from(node.children)) if (['value', 'statement', 'next'].includes(holder.tagName.toLowerCase())) {
            todo.push(...Array.from(holder.children).filter(child => ['block', 'shadow'].includes(child.tagName.toLowerCase())));
        }
    }
    const mutation = (node: Element, depth = 0): Record<string, unknown> => {
        if (depth > 32) throw new Error('mutation-too-deep');
        const result: Record<string, unknown> = Object.create(null);
        result.tagName = node.tagName.toLowerCase();
        result.children = Array.from(node.children).map(child => mutation(child, depth + 1));
        for (const attribute of Array.from(node.attributes)) if (attribute.name !== 'xmlns') {
            if (attribute.name.toLowerCase() === 'blockinfo') result.blockInfo = JSON.parse(attribute.value);
            else result[attribute.name] = attribute.value;
        }
        return result;
    };
    for (const [node, id] of ids) {
        const block: VmBlock = {id, opcode: node.getAttribute('type') ?? '', shadow: node.tagName.toLowerCase() === 'shadow',
            parent: null, next: null, topLevel: node === root, fields: Object.create(null), inputs: Object.create(null)};
        blocks[id] = block;
        for (const holder of Array.from(node.children)) {
            const tag = holder.tagName.toLowerCase(), name = holder.getAttribute('name') ?? '';
            if (tag === 'field') block.fields[name] = {name, value: holder.textContent ?? '', id: holder.getAttribute('id')};
            else if (tag === 'mutation') block.mutation = mutation(holder);
            else if (['value', 'statement', 'next'].includes(tag)) {
                const real = Array.from(holder.children).find(child => child.tagName.toLowerCase() === 'block');
                const shadow = Array.from(holder.children).find(child => child.tagName.toLowerCase() === 'shadow');
                const childId = ids.get(real ?? shadow!) ?? null;
                if (tag === 'next') block.next = childId;
                else block.inputs[name] = {name, block: childId, shadow: shadow ? ids.get(shadow) ?? null : null};
            }
        }
    }
    for (const block of Object.values(blocks)) {
        for (const id of [block.next, ...Object.values(block.inputs).flatMap(input => [input.block, input.shadow])]) if (id && blocks[id]) {
            blocks[id].parent = block.id;
            blocks[id].topLevel = false;
        }
    }
    return {blocks, rootId: ids.get(root)!};
};

export const printFragment = (blocks: BlockTable, rootId: string, schema: Schema, context: PrintContext = {},
    options: PrintOptions = {}, declaredIds?: ReadonlySet<string>): CodeFragment | null => {
    const original = blocks[rootId];
    if (!original || original.shadow || !Object.prototype.hasOwnProperty.call(schema, original.opcode)) return null;
    const shape = schema[original.opcode].shape;
    if (shape === 'shadow' || original.opcode === 'procedures_definition' || original.opcode.startsWith('argument_')) return null;
    const expression = shape === 'reporter' || shape === 'boolean';
    const root = {...original, parent: null, topLevel: !expression};
    let table: BlockTable = {...blocks, [rootId]: root}, schemaForPrint = schema;
    let only = rootId;
    if (expression) {
        // 仅供 printer 的表达式出口；合成 holder 的名字从不插入文本，所选 reporter 仍走 printer.value。
        only = 'palette-expression-holder';
        const opcode = '__palette_expression_holder';
        table = {...table, [only]: {id: only, opcode, shadow: false, topLevel: true, parent: null, next: null, fields: {},
            inputs: {VALUE: {name: 'VALUE', block: rootId, shadow: null}}}};
        table[rootId] = {...root, parent: only};
        schemaForPrint = {...schema, [opcode]: {shape: 'command', category: '__palette_expression', fields: {},
            inputs: {VALUE: {type: 'string'}}, parameters: ['VALUE']}};
    }
    const printed = printDslWithRanges(table, {}, {}, schemaForPrint, context,
        {...options, positions: false, anchors: false, only: [only]});
    const segment = printed.segments.find(item => item.kind === 'script');
    if (!segment || segment.problems || printed.missing.length || printed.shared.length) return null;
    // 不偷偷写声明区，也不拿 flyout 上别的角色的变量 id 编进目标页。
    const known = new Set([...(context.stage ?? []), ...(context.sprite ?? [])].map(variable => variable.id));
    if (printed.declarations.some(item => !known.has(item.id) || (declaredIds && !declaredIds.has(item.id)))) return null;
    let text = printed.text.slice(segment.start, segment.end);
    if (expression) {
        const call = astOf(text).body[0]?.expression;
        if (call?.type !== 'CallExpression' || call.arguments.length !== 1) return null;
        const arg = call.arguments[0];
        text = text.slice(arg.start, arg.end);
    }
    const snippet = expression ? snippetOf(`(${text});`).slice(1).replace(/\);\$0$/, '$0') : snippetOf(text);
    const spec = dynamicShape(original.opcode, schema[original.opcode], [], original)?.spec ?? schema[original.opcode];
    const hasStack = Object.values(spec.inputs).some(input => input.type === 'stack') ||
        spec.variadic?.some(group => group.slots.some(slot => slot.kind === 'branch')) ||
        (original.opcode === 'procedures_call' && /%c/.test(String(original.mutation?.proccode ?? '')));
    const body = shape === 'command' && hasStack ? firstBody(text) : null;
    const wrapBody = body && !body.body.length && /^\s*$/.test(text.slice(body.start + 1, body.end - 1)) ?
        {start: body.start + 1, end: body.end - 1} : undefined;
    return {text, snippet, kind: expression ? 'expression' : shape === 'hat' ? 'hat' : 'statement', opcode: original.opcode,
        ...(wrapBody ? {wrapBody} : {})};
};

/** A selection must be contiguous complete siblings in a single script/body, including at most surrounding whitespace. */
const planWrap = (text: string, ast: Node, start: number, end: number, fragment: CodeFragment, schema: Schema,
    declarations: string): Insertion | null => {
    if (fragment.kind !== 'statement' || !fragment.wrapBody) return null;
    const body = firstBody(fragment.text);
    if (!body || body.body.length || body.start + 1 !== fragment.wrapBody.start || body.end - 1 !== fragment.wrapBody.end) return null;
    const nodes: Node[] = [], pending = [ast];
    while (pending.length) {
        const node = pending.pop()!;
        nodes.push(node);
        pending.push(...children(node));
    }
    // Use the actual DSL parser/schema for hat classification (including extension hats), not opcode spellings.
    const declared = parseDsl(declarations, {schema});
    if (declared.diagnostics.length) return null;
    const parsed = parseDsl(text, {schema, known: {
        variables: new Set(declared.declarations.filter(item => item.type === 'variable').map(item => item.identifier)),
        lists: new Set(declared.declarations.filter(item => item.type === 'list').map(item => item.identifier))
    }});
    if (parsed.diagnostics.length) return null;
    const values: unknown[] = [...parsed.scripts];
    while (values.length) {
        const value = values.pop();
        if (!value || typeof value !== 'object') continue;
        const call = value as Node;
        if (typeof call.opcode === 'string' && (schema[call.opcode]?.shape === 'hat' || call.opcode === 'procedures_definition') &&
            call.start >= start && call.end <= end) return null;
        values.push(...Object.values(value));
    }
    const segment = splitSegments(text).find(item => start >= item.start && end <= item.end ||
        /^\s*$/.test(text.slice(start, item.start)) && /^\s*$/.test(text.slice(item.end, end)) && start <= item.start && end >= item.end);
    if (!segment || segment.kind !== 'script') return null;
    const container = nodes.filter(node => node.type === 'Program' || node.type === 'BlockStatement').find(node => {
        const low = node.type === 'Program' ? 0 : node.start + 1, high = node.type === 'Program' ? text.length : node.end - 1;
        if (start < low || end > high) return false;
        const statements = node.body.filter((statement: Node) => statement.end > start && statement.start < end);
        return statements.length && statements.every((statement: Node) => statement.start >= start && statement.end <= end) &&
            /^\s*$/.test(text.slice(start, statements[0].start)) && /^\s*$/.test(text.slice(statements[statements.length - 1].end, end));
    });
    if (!container || nodes.some(node => node.start >= start && node.end <= end &&
        (['VariableDeclaration', 'FunctionDeclaration', 'ClassDeclaration', 'EmptyStatement'].includes(node.type) ||
        // A frame is document structure, not a stack statement. Its body siblings are eligible,
        // but capturing the frame wrapper (or crossing frames) is not.
        node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'frame'))) return null;
    const statements = container.body.filter((statement: Node) => statement.start >= start && statement.end <= end);
    const first = statements[0], last = statements[statements.length - 1];
    // A callback wrapper must not capture an existing identifier from the selected source.
    const selectedNames = new Set(nodes.filter(node => node.type === 'Identifier' && node.start >= first.start && node.end <= last.end)
        .map(node => node.name));
    const templateNodes = [astOf(fragment.text)];
    while (templateNodes.length) {
        const node = templateNodes.pop()!;
        if (node.type === 'ArrowFunctionExpression' && node.body.start === body.start &&
            node.params.some((parameter: Node) => parameter.type !== 'Identifier' || selectedNames.has(parameter.name))) return null;
        templateNodes.push(...children(node));
    }
    const lineStart = text.lastIndexOf('\n', first.start - 1) + 1;
    const indent = /^[\t ]*/.exec(text.slice(lineStart, first.start))![0];
    // Replacing complete-line selections includes their original indent; token selections leave it outside the edit.
    const leading = text.slice(start, first.start), trailing = text.slice(last.end, end);
    const selected = text.slice(first.start, last.end);
    const reindent = (value: string): string => value.replace(/\n/g, '\n' + indent);
    // Moving code one level must not indent raw multiline template/literal contents (that changes their value).
    const protectedText = nodes.filter(node => node.type === 'TemplateElement' || node.type === 'Literal');
    const moved = selected.replace(/\n/g, (_newline, index: number) =>
        protectedText.some(node => first.start + index >= node.start && first.start + index < node.end) ? '\n' : '\n    ');
    const inner = '\n' + indent + '    ' + moved + '\n' + indent;
    const prefix = reindent(fragment.text.slice(0, body.start + 1));
    const suffix = reindent(fragment.text.slice(body.end - 1));
    const candidate = leading + prefix + inner + suffix + trailing;
    const literal = {start: leading.length + prefix.length, end: leading.length + prefix.length + inner.length};
    return {start, end, text: candidate, snippet: snippetFor(candidate, literal)};
};

/** 只接受 AST 证实的语句边界、整句选区或完整表达式槽。没有可解析 AST 时明确拒绝，不猜光标。 */
export const planInsertion = (text: string, offset: number, fragment: CodeFragment, selectionEnd = offset,
    schema: Schema = coreSchema as Schema, declarations = ''): Insertion | null => {
    if (offset < 0 || selectionEnd < offset || selectionEnd > text.length) return null;
    let ast: Node;
    try { ast = astOf(text); } catch { return null; }
    const pending: Node[] = [ast];
    const boundaries = new Set<number>();
    const slots: Node[] = [];
    const comments: Array<{start: number; end: number}> = [];
    parse(text, {ecmaVersion: 2022, onComment: (_block, _value, start, end) => comments.push({start, end})});
    if (comments.some(comment => offset >= comment.start && offset < comment.end ||
        selectionEnd > offset && selectionEnd > comment.start && selectionEnd < comment.end)) return null;
    if (selectionEnd !== offset && fragment.kind !== 'expression') return planWrap(text, ast, offset, selectionEnd, fragment, schema, declarations);
    while (pending.length) {
        const node = pending.pop()!;
        if (node.type === 'Program' || node.type === 'BlockStatement') {
            const start = node.type === 'Program' ? 0 : node.start + 1;
            const end = node.type === 'Program' ? text.length : node.end - 1;
            let from = start;
            for (const statement of node.body) {
                if (/^\s*$/.test(text.slice(from, statement.start)) && offset >= from && offset <= statement.start) boundaries.add(offset);
                boundaries.add(statement.start);
                boundaries.add(statement.end);
                from = statement.end;
            }
            if (/^\s*$/.test(text.slice(from, end)) && offset >= from && offset <= end) boundaries.add(offset);
        }
        if (node.type === 'CallExpression') slots.push(...node.arguments.filter((arg: Node) => !['ArrowFunctionExpression', 'FunctionExpression', 'SpreadElement'].includes(arg.type)));
        if (['BinaryExpression', 'LogicalExpression', 'AssignmentExpression'].includes(node.type)) slots.push(node.right, ...(node.type === 'AssignmentExpression' ? [] : [node.left]));
        if (node.type === 'UnaryExpression') slots.push(node.argument);
        if (node.type === 'ConditionalExpression') slots.push(node.test, node.consequent, node.alternate);
        if (node.type === 'IfStatement' || node.type === 'WhileStatement') slots.push(node.test);
        pending.push(...children(node));
    }
    if (fragment.kind === 'expression') {
        const slot = slots.filter(node => offset >= node.start && offset <= node.end &&
            (selectionEnd === offset || (offset === node.start && selectionEnd === node.end)))
            .sort((a, b) => a.end - a.start - (b.end - b.start))[0];
        if (!slot || ['ObjectExpression', 'ArrayExpression'].includes(slot.type)) return null;
        // 外加括号保住父表达式优先级；Monaco 插的是片段自己的参数，不是整条调用。
        return {start: slot.start, end: slot.end, text: `(${fragment.text})`, snippet: `(${fragment.snippet.replace(/\$0$/, '')})$0`};
    }
    // Nonempty statement selections were checked by planWrap; never fall back to destructive replacement.
    if (selectionEnd !== offset || !boundaries.has(offset)) return null;
    const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
    const before = text.slice(lineStart, offset);
    const indent = /^\s*$/.test(before) ? before : /^\s*/.exec(before)?.[0] ?? '';
    const lead = offset && !/^\s*$/.test(before) ? '\n' + indent : '';
    const tail = text.slice(offset).startsWith('\n') || offset === text.length ? '\n' : '\n' + indent;
    const reindent = (value: string): string => value.replace(/\n/g, '\n' + indent);
    if (fragment.kind === 'hat' && indent) return null;
    return {start: offset, end: offset, text: lead + reindent(fragment.text) + tail,
        snippet: escape(lead) + reindent(fragment.snippet) + escape(tail)};
};

/** Pointer-only statement snapping. Click/text callers must keep using strict planInsertion.
 * The deepest containing body fixes the sibling/depth context; never search an outer body
 * when a reporter, callback header or binder is under the pointer. Compile validation and
 * the single Monaco edit remain the caller's responsibility.
 */
export const planPointerInsertion = (text: string, offset: number, fragment: CodeFragment, selectionEnd = offset,
    schema: Schema = coreSchema as Schema, declarations = ''): Insertion | null => {
    if (!Number.isInteger(offset) || offset < 0 || selectionEnd < offset || selectionEnd > text.length) return null;
    // Wrapping and expression replacement are already exact AST operations, not snapping.
    if (fragment.kind !== 'statement' || selectionEnd !== offset) {
        return planInsertion(text, offset, fragment, selectionEnd, schema, declarations);
    }
    let ast: Node;
    const comments: Array<{start: number; end: number}> = [];
    try {
        ast = parse(text, {ecmaVersion: 2022, onComment: (_block, _value, start, end) => comments.push({start, end})});
    } catch { return null; }
    if (comments.some(comment => offset >= comment.start && offset < comment.end)) return null;
    const pending: Array<{node: Node; parent?: Node}> = [{node: ast}];
    const bodies: Node[] = [];
    while (pending.length) {
        const {node, parent} = pending.pop()!;
        const contains = offset >= node.start && offset < node.end;
        if (contains && ['VariableDeclaration', 'FunctionDeclaration', 'ClassDeclaration'].includes(node.type)) return null;
        if (contains && ['ArrowFunctionExpression', 'FunctionExpression'].includes(node.type) &&
            !(node.body.type === 'BlockStatement' && offset > node.body.start && offset < node.body.end)) return null;
        // A nested call is an expression/reporter site, not a statement line. In particular
        // don't escape a reporter's lambda body to a surrounding command boundary.
        if (contains && node.type === 'CallExpression' && parent?.type !== 'ExpressionStatement') return null;
        if (node.type === 'Program' || node.type === 'BlockStatement') {
            const low = node.type === 'Program' ? 0 : node.start + 1;
            const high = node.type === 'Program' ? text.length : node.end - 1;
            if (offset >= low && offset <= high) bodies.push(node);
        }
        pending.push(...children(node).map(child => ({node: child, parent: node})));
    }
    const body = bodies.sort((a, b) => a.end - a.start - (b.end - b.start))[0];
    if (!body) return null;
    // Exact whitespace/statement boundaries retain their existing formatting behavior.
    const exact = planInsertion(text, offset, fragment, offset, schema, declarations);
    if (exact) return exact;
    const statement = body.body.find((node: Node) => offset > node.start && offset < node.end);
    if (!statement || ['VariableDeclaration', 'FunctionDeclaration', 'ClassDeclaration', 'EmptyStatement'].includes(statement.type)) return null;
    const candidates = [statement.start, statement.end].sort((a, b) => Math.abs(a - offset) - Math.abs(b - offset) || a - b);
    for (const boundary of candidates) {
        const insertion = planInsertion(text, boundary, fragment, boundary, schema, declarations);
        if (insertion) return insertion;
    }
    return null;
};

/** 在写 Monaco 前验证候选文本。编译只验证、绝不 land；真正写入由 doc 的现有自动 flush 完成。 */
export const insertionCompiles = (text: string, insertion: Insertion, schema: Schema, options: CompileOptions = {}, declarations = '',
    segment: Pick<SegmentCompileOptions, 'base' | 'baseComments' | 'topId'> = {}): boolean => {
    const candidate = text.slice(0, insertion.start) + insertion.text + text.slice(insertion.end);
    const {baseBlocks: _blocks, baseComments: _comments, baseFrames: _frames, anchors: _anchors, ...compile} = options;
    const result = compileSegment(candidate, {...compile, ...segment, schema, declarations, autoLayout: false});
    return result.ok && !!result.blocks && !result.diagnostics.length && !result.createdVariables.length &&
        !Object.keys(result.createdBroadcasts).length;
};
