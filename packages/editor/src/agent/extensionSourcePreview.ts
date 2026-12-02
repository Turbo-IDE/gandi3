import {Parser, type Node} from 'acorn';

/** Data-only boundary. The caller owns acquisition, approval, cancellation and provenance. */
export interface ExtensionPreviewSource {
    extensionId: string;
    sourceText: string;
    sourceURL?: string;
    locale?: string;
}
export type ExtensionPreviewSourceProvider = (
    extensionId: string, signal?: AbortSignal
) => Promise<ExtensionPreviewSource | null>;

export const EXTENSION_PREVIEW_LIMITS = Object.freeze({
    sourceBytes: 8 * 1024 * 1024, astNodes: 100_000, steps: 100_000,
    blocks: 500, textLength: 1024, depth: 64, parseDepth: 256, diagnostics: 200
});
export interface PreviewRange {start: number; end: number; byteStart: number; byteEnd: number}
export interface PreviewDiagnostic {code: string; message: string; range?: PreviewRange}
export interface PreviewArgument {
    name: string; type?: string; typeReference?: string;
    defaultValue?: string | number | boolean | null; menu?: string; unavailable: string[];
}
export interface PreviewBlock {
    id: string; opcode: string; text?: string; type?: string; typeReference?: string;
    arguments: PreviewArgument[]; sourceRange: PreviewRange; unavailable: string[]; runnable: false;
}
export interface PreviewMenu {
    name: string; items: Array<{text: string; value: string | number | boolean | null}>;
    acceptReporters?: boolean; dynamic: boolean; unavailable: string[];
}
export interface ExtensionSourcePreview {
    extensionId: string; sourceURL?: string; sourcePresent: boolean;
    confidence: 'partial' | 'unknown'; complete: false; runnable: false;
    blocks: PreviewBlock[]; menus: PreviewMenu[]; diagnostics: PreviewDiagnostic[];
    unavailable: string[]; analysis: {sourceBytes: number; astNodes: number; steps: number};
}

type Ast = Node & Record<string, unknown>;
type Primitive = string | number | boolean | null;
type Value =
    | {kind: 'primitive'; value: Primitive; node: Ast}
    | {kind: 'object'; entries: Map<string, Value>; node: Ast}
    | {kind: 'array'; items: Value[]; node: Ast}
    | {kind: 'unknown'; reason: string; node: Ast};
interface Scope {parent?: Scope; bindings: Map<string, Ast | null>; functionScope?: boolean}
const isNode = (value: unknown): value is Ast =>
    typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';
const child = (node: Ast, key: string): Ast | undefined => isNode(node[key]) ? node[key] as Ast : undefined;
const children = (node: Ast, key: string): Ast[] => Array.isArray(node[key]) ? node[key].filter(isNode) : [];
const functionNode = (node: Ast): boolean =>
    ['FunctionExpression', 'FunctionDeclaration', 'ArrowFunctionExpression'].includes(node.type);
const primitive = (value: Value | undefined): Primitive | undefined => value?.kind === 'primitive' ? value.value : undefined;
const stringValue = (value: Value | undefined): string | undefined => {
    const result = primitive(value);
    return typeof result === 'string' ? result : undefined;
};
const field = (value: Value, key: string): Value | undefined => value.kind === 'object' ? value.entries.get(key) : undefined;
const staticKey = (node: Ast): string | undefined => {
    if (node.type === 'Identifier') return typeof node.name === 'string' ? node.name : undefined;
    if (node.type === 'Literal' && ['string', 'number'].includes(typeof node.value)) return String(node.value);
    return undefined;
};
const property = (node: Ast, key: string): Ast | undefined => children(node, 'properties').find(p =>
    p.type === 'Property' && !p.computed && staticKey(child(p, 'key')!) === key);

/** Never executes source, constructors, getInfo, translation functions, menu hooks or network requests.
 * Results describe source syntax, NOT evaluated getInfo or the installed/runtime palette.
 * Only own entries of internally-created Maps are read; no source object/prototype/getter exists.
 */
export function extractExtensionSourcePreview(input: ExtensionPreviewSource): ExtensionSourcePreview {
    const result: ExtensionSourcePreview = {
        extensionId: input.extensionId.slice(0, EXTENSION_PREVIEW_LIMITS.textLength),
        sourceURL: input.sourceURL?.slice(0, EXTENSION_PREVIEW_LIMITS.textLength), sourcePresent: input.sourceText.length > 0,
        confidence: 'unknown', complete: false, runnable: false, blocks: [], menus: [], diagnostics: [],
        unavailable: ['runtime getInfo result', 'runtime palette visibility', 'extension execution and hooks'],
        analysis: {sourceBytes: 0, astNodes: 0, steps: 0}
    };
    const source = input.sourceText;
    const cap = EXTENSION_PREVIEW_LIMITS;
    // UTF-8 is at least one byte per UTF-16 code unit except paired surrogates (still >=2 bytes).
    if (source.length > cap.sourceBytes) {
        result.analysis.sourceBytes = source.length;
        result.diagnostics.push({code: 'SOURCE_LIMIT', message: 'Source exceeds the 8 MiB limit.'});
        return result;
    }
    result.analysis.sourceBytes = new TextEncoder().encode(source).length;
    if (result.analysis.sourceBytes > cap.sourceBytes) {
        result.diagnostics.push({code: 'SOURCE_LIMIT', message: 'UTF-8 source exceeds the 8 MiB limit.'});
        return result;
    }
    const byteOffsets = new Uint32Array(source.length + 1);
    let bytes = 0;
    for (let i = 0; i < source.length; i++) {
        byteOffsets[i] = bytes;
        const c = source.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < source.length &&
            source.charCodeAt(i + 1) >= 0xdc00 && source.charCodeAt(i + 1) <= 0xdfff) {
            byteOffsets[++i] = bytes; bytes += 4;
        } else bytes += c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
    }
    byteOffsets[source.length] = bytes;
    const range = (node: Ast): PreviewRange => ({start: node.start, end: node.end,
        byteStart: byteOffsets[node.start], byteEnd: byteOffsets[node.end]});
    const diagnose = (code: string, message: string, node?: Ast): void => {
        if (result.diagnostics.length < cap.diagnostics) {
            result.diagnostics.push({code, message, ...(node ? {range: range(node)} : {})});
        }
    };
    const tick = (): void => {
        if (result.analysis.steps === cap.steps) throw new Error('STEP_LIMIT');
        result.analysis.steps++;
    };
    const text = (value: string): string => {
        if (value.length > cap.textLength) diagnose('TEXT_LIMIT', 'Preview string truncated to 1024 code units.');
        return value.slice(0, cap.textLength);
    };
    const unknown = (node: Ast, reason: string): Value => ({kind: 'unknown', node, reason});
    try {
        // Acorn's public plugin mechanism bounds node allocation DURING parsing, not after a huge AST is built.
        const BoundedParser = Parser.extend(Base => {
            const internals = Base.prototype as unknown as {
                startNode: (...args: unknown[]) => Node;
                startNodeAt: (...args: unknown[]) => Node;
            };
            const count = (): void => {
                if (result.analysis.astNodes === cap.astNodes) throw new Error('AST_LIMIT');
                result.analysis.astNodes++;
            };
            return class extends Base {
                startNode(...args: unknown[]): Node {count(); return internals.startNode.apply(this, args);}
                startNodeAt(...args: unknown[]): Node {count(); return internals.startNodeAt.apply(this, args);}
            };
        });
        // Tokenize before recursive parsing: quoted strings/comments/regexes do not count as nesting.
        const tokenizer = BoundedParser.tokenizer(source, {ecmaVersion: 'latest', sourceType: 'module'});
        let nesting = 0;
        let tokens = 0;
        for (;;) {
            const token = tokenizer.getToken();
            if (++tokens > cap.astNodes * 4) throw new Error('AST_LIMIT');
            const label = token.type.label;
            if (label === 'eof') break;
            if (['(', '[', '{', '${'].includes(label) && ++nesting > cap.parseDepth) throw new Error('DEPTH_LIMIT');
            if ([')', ']', '}'].includes(label)) nesting--;
        }
        // Also bound delimiter-free recursion (unary chains, assignment chains, nested statements).
        const GuardedParser = BoundedParser.extend(Base => {
            let recursion = 0;
            class Guarded extends Base {}
            const proto = Base.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
            for (const name of ['parseMaybeUnary', 'parseMaybeAssign', 'parseStatement', 'parseExprOp']) {
                Object.defineProperty(Guarded.prototype, name, {value: function (...args: unknown[]): unknown {
                    if (++recursion > cap.parseDepth) throw new Error('DEPTH_LIMIT');
                    try {return proto[name].apply(this, args);} finally {recursion--;}
                }});
            }
            return Guarded;
        });
        const root = GuardedParser.parse(source, {ecmaVersion: 'latest', sourceType: 'module'}) as unknown as Ast;
        const scopes = new Map<Ast, Scope>();
        const objects: Ast[] = [];
        const candidates: Ast[] = [];
        const mutations: Ast[] = [];
        const parents = new Map<Ast, Ast>();
        const declarations: Array<{node: Ast; scope: Scope}> = [];
        const names = (pattern: Ast | undefined): string[] => {
            if (!pattern) return [];
            if (pattern.type === 'Identifier') return [String(pattern.name)];
            if (pattern.type === 'RestElement') return names(child(pattern, 'argument'));
            if (pattern.type === 'AssignmentPattern') return names(child(pattern, 'left'));
            if (pattern.type === 'ArrayPattern') return children(pattern, 'elements').flatMap(names);
            if (pattern.type === 'ObjectPattern') return children(pattern, 'properties').flatMap(p =>
                names(child(p, p.type === 'RestElement' ? 'argument' : 'value')));
            return [];
        };
        const declare = (scope: Scope, name: string, init: Ast | null): void => {
            scope.bindings.set(name, scope.bindings.has(name) ? null : init);
        };
        const stack: Array<{node: Ast; scope: Scope; parent?: Ast}> = [
            {node: root, scope: {bindings: new Map(), functionScope: true}}
        ];
        while (stack.length) {
            tick();
            const {node, parent, scope: inherited} = stack.pop()!;
            let scope = inherited;
            if (parent) parents.set(node, parent);
            if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') {
                for (const name of names(child(node, 'id'))) declare(inherited, name, null);
            }
            if (functionNode(node) || ['BlockStatement', 'CatchClause', 'ForStatement', 'ForInStatement',
                'ForOfStatement', 'SwitchStatement', 'ClassExpression', 'ClassDeclaration'].includes(node.type)) {
                scope = {parent: inherited, bindings: new Map(), functionScope: functionNode(node)};
            }
            if (functionNode(node)) {
                for (const param of children(node, 'params')) for (const name of names(param)) declare(scope, name, null);
                if (node.type === 'FunctionExpression') for (const name of names(child(node, 'id'))) declare(scope, name, null);
            }
            if (node.type === 'CatchClause') for (const name of names(child(node, 'param'))) declare(scope, name, null);
            if (node.type === 'ImportDeclaration') for (const specifier of children(node, 'specifiers')) {
                for (const name of names(child(specifier, 'local'))) declare(scope, name, null);
            }
            if (node.type === 'VariableDeclaration') declarations.push({node, scope});
            scopes.set(node, scope);
            if (['AssignmentExpression', 'UpdateExpression', 'CallExpression'].includes(node.type)) mutations.push(node);
            if (node.type === 'ObjectExpression') {
                objects.push(node);
                const key = child(property(node, 'key') ?? node, 'value');
                const value = child(property(node, 'value') ?? node, 'value');
                if (key?.type === 'Literal' && key.value === 'getInfo' && value && functionNode(value)) candidates.push(value);
            }
            if ((node.type === 'MethodDefinition' || node.type === 'Property') && !node.computed &&
                (node.kind === 'method' || node.kind === 'init') &&
                staticKey(child(node, 'key') ?? node) === 'getInfo') {
                const value = child(node, 'value');
                if (value && functionNode(value)) candidates.push(value);
            }
            for (const value of Object.values(node)) {
                if (isNode(value)) stack.push({node: value, scope, parent: node});
                else if (Array.isArray(value)) for (const item of value) {
                    if (isNode(item)) stack.push({node: item, scope, parent: node});
                }
            }
        }
        for (const {node, scope} of declarations) {
            let target = scope;
            if (node.kind === 'var') while (!target.functionScope && target.parent) target = target.parent;
            // Only unconditional, direct declaration initializers are admissible data.
            const parent = parents.get(node);
            const direct = parent?.type === 'Program' || (parent?.type === 'BlockStatement' &&
                functionNode(parents.get(parent) ?? root));
            for (const declaration of children(node, 'declarations')) {
                const id = child(declaration, 'id');
                for (const name of names(id)) declare(target, name,
                    direct && id?.type === 'Identifier' ? child(declaration, 'init') ?? null : null);
            }
        }
        const invalidBindings = new Set<Ast>();
        const binding = (node: Ast): Ast | null | undefined => {
            let s = scopes.get(node);
            while (s && !s.bindings.has(String(node.name))) s = s.parent;
            return s?.bindings.get(String(node.name));
        };
        for (const mutation of mutations) {
            tick();
            let target = child(mutation, mutation.type === 'AssignmentExpression' ? 'left' :
                mutation.type === 'UpdateExpression' ? 'argument' : 'callee');
            if (mutation.type === 'CallExpression') {
                if (target?.type === 'MemberExpression') {
                    const k = child(target, 'property');
                    target = target.computed || ['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill',
                        'copyWithin'].includes(String(k?.name)) ? child(target, 'object') : undefined;
                } else target = undefined;
            }
            while (target?.type === 'MemberExpression') target = child(target, 'object');
            if (target?.type === 'Identifier') {
                const init = binding(target);
                if (init) invalidBindings.add(init);
            } else if (mutation.type === 'AssignmentExpression') {
                for (const name of names(child(mutation, 'left'))) {
                    const synthetic = {...mutation, type: 'Identifier', name} as Ast;
                    scopes.set(synthetic, scopes.get(mutation)!);
                    const init = binding(synthetic);
                    if (init) invalidBindings.add(init);
                }
            }
            // Passing a binding directly to an arbitrary call can mutate it. Literal array/object
            // arguments remain syntax-only (Camera's __hideBlocks receives an array of block refs).
            if (mutation.type === 'CallExpression') for (const arg of children(mutation, 'arguments')) {
                const callee = child(mutation, 'callee');
                if (callee?.type === 'MemberExpression' && !callee.computed && child(callee, 'property')?.name === 'concat') continue;
                if (arg.type !== 'Identifier') continue;
                const init = binding(arg);
                if (init && init.type !== 'Literal') invalidBindings.add(init);
            }
        }
        // Propagate aliases conservatively: a mutation through either alias makes both unresolved.
        let changed = true;
        while (changed) {
            changed = false;
            for (const {node} of declarations) for (const declaration of children(node, 'declarations')) {
                tick();
                const init = child(declaration, 'init');
                if (init?.type !== 'Identifier') continue;
                const original = binding(init);
                if (!original) continue;
                if (invalidBindings.has(init) && !invalidBindings.has(original)) {
                    invalidBindings.add(original); changed = true;
                }
                if (invalidBindings.has(original) && !invalidBindings.has(init)) {
                    invalidBindings.add(init); changed = true;
                }
            }
        }
        const resolving = new Set<Ast>();
        const dictionary = new Map<string, string>();
        const evaluate = (node: Ast, depth = 0): Value => {
            tick();
            if (depth > cap.depth) return unknown(node, 'Expression nesting limit');
            const next = (n: Ast): Value => evaluate(n, depth + 1);
            if (node.type === 'Literal' && (node.value === null || ['string', 'number', 'boolean'].includes(typeof node.value))) {
                return {kind: 'primitive', value: node.value as Primitive, node};
            }
            if (node.type === 'Identifier' && typeof node.name === 'string') {
                let scope = scopes.get(node);
                while (scope && !scope.bindings.has(node.name)) scope = scope.parent;
                const init = scope?.bindings.get(node.name);
                if (!init || init.start > node.start || resolving.has(init) || invalidBindings.has(init)) {
                    return unknown(node, 'Unresolved, mutated or cyclic binding');
                }
                resolving.add(init);
                const value = next(init);
                resolving.delete(init);
                return value;
            }
            if (node.type === 'ObjectExpression') {
                const entries = new Map<string, Value>();
                for (const p of children(node, 'properties')) {
                    tick();
                    if (p.type === 'SpreadElement') {
                        const v = next(child(p, 'argument')!);
                        if (v.kind === 'object') for (const [k, val] of v.entries) {tick(); entries.set(k, val);}
                        else {entries.clear(); entries.set('*unknown spread*', v);}
                        continue;
                    }
                    const keyNode = child(p, 'key');
                    const k = keyNode ? (p.computed ? stringValue(next(keyNode)) : staticKey(keyNode)) : undefined;
                    if (k === undefined) {entries.clear(); entries.set('*unknown key*', unknown(p, 'Computed key')); continue;}
                    const v = child(p, 'value');
                    entries.set(k, p.kind !== 'init' || p.method || !v ? unknown(p, 'Accessor or function') : next(v));
                }
                return {kind: 'object', entries, node};
            }
            if (node.type === 'ArrayExpression') {
                const items: Value[] = [];
                for (const element of node.elements as Array<Ast | null>) {
                    if (!element) {items.push(unknown(node, 'Array hole')); continue;}
                    if (element.type === 'SpreadElement') {
                        const v = next(child(element, 'argument')!);
                        if (v.kind === 'array') for (const item of v.items) {tick(); items.push(item);}
                        else items.push(unknown(element, 'Dynamic spread'));
                    } else items.push(next(element));
                    if (items.length > cap.steps) throw new Error('STEP_LIMIT');
                }
                return {kind: 'array', items, node};
            }
            if (node.type === 'MemberExpression') {
                const obj = next(child(node, 'object')!);
                const keyNode = child(node, 'property')!;
                const k = node.computed ? primitive(next(keyNode)) : staticKey(keyNode);
                if ((typeof k === 'string' || typeof k === 'number') && obj.kind === 'object') {
                    return obj.entries.get(String(k)) ?? unknown(node, 'No own literal property');
                }
                if (obj.kind === 'array' && typeof k === 'number' && Number.isInteger(k) && k >= 0) {
                    return obj.items[k] ?? unknown(node, 'No literal array element');
                }
                return unknown(node, 'Dynamic member (including imported enums)');
            }
            if (node.type === 'UnaryExpression') {
                const v = primitive(next(child(node, 'argument')!));
                if (v !== undefined && node.operator === '!') return {kind: 'primitive', value: !v, node};
                if (typeof v === 'number' && (node.operator === '-' || node.operator === '+')) {
                    return {kind: 'primitive', value: node.operator === '-' ? -v : v, node};
                }
            }
            if (node.type === 'CallExpression') {
                const callee = child(node, 'callee')!;
                const prop = child(callee, 'property');
                const obj = child(callee, 'object');
                if (callee.type === 'MemberExpression' && !callee.computed && prop?.name === 'fm' &&
                    obj?.type === 'ThisExpression' && children(node, 'arguments').length === 1) {
                    const value = next(children(node, 'arguments')[0]);
                    const entries = value.kind === 'object' ? [...value.entries] : [];
                    const k = entries.length === 1 ? entries[0][0] : stringValue(value);
                    const fallback = entries.length === 1 ? stringValue(entries[0][1]) : undefined;
                    const translated = k ? dictionary.get(k) ?? fallback : undefined;
                    return translated !== undefined ? {kind: 'primitive', value: translated, node} : unknown(node, 'Translation unavailable');
                }
                if (callee.type === 'MemberExpression' && !callee.computed && prop?.name === 'concat' && obj) {
                    const base = next(obj);
                    if (base.kind === 'array') {
                        const items: Value[] = [];
                        for (const item of base.items) {tick(); items.push(item);}
                        for (const arg of children(node, 'arguments')) {
                            const value = next(arg);
                            if (value.kind === 'array') for (const item of value.items) {tick(); items.push(item);}
                            else items.push(value);
                            if (items.length > cap.steps) throw new Error('STEP_LIMIT');
                        }
                        return {kind: 'array', items, node};
                    }
                }
            }
            return unknown(node, `Unsupported ${node.type}; not executed`);
        };
        if (candidates.length !== 1) {
            diagnose(candidates.length ? 'AMBIGUOUS_GETINFO' : 'GETINFO_UNAVAILABLE',
                candidates.length ? 'Multiple getInfo methods; supply an extension-specific module.' : 'No supported getInfo method in supplied source.');
            return result;
        }
        const method = candidates[0];
        const scope = scopes.get(method)!;
        // Camera passes {NS:w,cn:d,en:f} inside its constructor (a sibling of getInfo).
        // Require matching NS and declarations shared with getInfo, never unrelated global dictionaries.
        const ancestors = new Set<Scope>();
        for (let s: Scope | undefined = scope; s; s = s.parent) ancestors.add(s);
        const sharedBinding = (node: Ast): boolean => {
            if (node.type === 'Literal' || node.type === 'ObjectExpression') return ancestors.has(scopes.get(node)!);
            if (node.type !== 'Identifier' || typeof node.name !== 'string') return false;
            let s = scopes.get(node);
            while (s && !s.bindings.has(node.name)) s = s.parent;
            return !!s && ancestors.has(s);
        };
        const tables = objects.filter(o => property(o, 'NS') && (property(o, 'en') || property(o, 'cn')) &&
            ['NS', 'en', 'cn'].every(k => {
                const p = property(o, k); const v = p ? child(p, 'value') : undefined;
                return !v || sharedBinding(v);
            }));
        const matchingTables = tables.map(table => evaluate(table))
            .filter(value => stringValue(field(value, 'NS')) === input.extensionId);
        if (matchingTables.length === 1) {
            const want = (input.locale ?? 'en').toLowerCase();
            const language = want.startsWith('zh') || want === 'cn' ? 'cn' : 'en';
            const words = field(matchingTables[0], language);
            if (words?.kind === 'object') for (const [k, v] of words.entries) {
                const word = stringValue(v); if (word !== undefined) dictionary.set(k, word);
            }
        } else if (matchingTables.length > 1) diagnose('TRANSLATION_AMBIGUOUS',
            'Multiple matching translation tables; only inline fallback text is previewed.');
        const body = child(method, 'body');
        const statements = body?.type === 'BlockStatement' ? children(body, 'body') : [];
        const returns = statements.filter(s => s.type === 'ReturnStatement');
        if (returns.length !== 1 || !child(returns[0], 'argument')) {
            diagnose('RETURN_UNAVAILABLE', 'Only a single direct return expression is supported.', method);
            return result;
        }
        if (statements.some(statement => ['IfStatement', 'SwitchStatement', 'TryStatement', 'ThrowStatement',
            'ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement',
            'WithStatement', 'LabeledStatement'].includes(statement.type))) {
            diagnose('CONTROL_FLOW_UNAVAILABLE', 'Conditional or exceptional getInfo control flow is not attributed.', method);
            return result;
        }
        for (const statement of statements) if (!['VariableDeclaration', 'ReturnStatement'].includes(statement.type)) {
            diagnose('STATEMENT_NOT_EXECUTED', 'getInfo contains unexecuted statements; runtime effects/visibility are unknown.', statement);
        }
        const info = evaluate(child(returns[0], 'argument')!);
        const actualId = stringValue(field(info, 'id'));
        if (actualId !== undefined && actualId !== input.extensionId) {
            diagnose('EXTENSION_ID_MISMATCH', 'Literal getInfo id differs from requested extension id.', info.node);
            return result;
        }
        if (!actualId) {
            diagnose('ID_UNAVAILABLE', 'getInfo id could not be statically attributed; no blocks are attributed.', info.node);
            return result;
        }
        const getString = (value: Value, key: string, missing: string[]): string | undefined => {
            const v = stringValue(field(value, key));
            if (v === undefined) missing.push(key);
            return v === undefined ? undefined : text(v);
        };
        const reference = (value: Value | undefined): string | undefined =>
            value?.kind === 'unknown' ? text(source.slice(value.node.start, value.node.end)) : undefined;
        const blockValues = field(info, 'blocks');
        if (blockValues?.kind !== 'array') diagnose('BLOCKS_UNAVAILABLE', 'blocks is not a supported static array.', info.node);
        else for (const value of blockValues.items) {
            tick();
            if (result.blocks.length === cap.blocks) {diagnose('BLOCK_LIMIT', 'Only the first 500 block entries are previewed.'); break;}
            if (value.kind === 'primitive' && typeof value.value === 'string') continue; // labels/separators, not opcodes
            const opcode = stringValue(field(value, 'opcode'));
            if (!opcode) {diagnose('BLOCK_UNAVAILABLE', 'Dynamic block, helper or non-opcode entry omitted.', value.node); continue;}
            const missing: string[] = [];
            const blockText = getString(value, 'text', missing);
            const type = getString(value, 'blockType', missing);
            const args: PreviewArgument[] = [];
            const argumentsValue = field(value, 'arguments');
            if (argumentsValue?.kind === 'object') for (const [name, argument] of argumentsValue.entries) {
                const unavailable: string[] = [];
                const argumentType = getString(argument, 'type', unavailable);
                const defaultValue = primitive(field(argument, 'defaultValue'));
                if (field(argument, 'defaultValue') && defaultValue === undefined) unavailable.push('defaultValue');
                const menu = stringValue(field(argument, 'menu'));
                if (field(argument, 'menu') && menu === undefined) unavailable.push('menu');
                args.push({name: text(name), type: argumentType, typeReference: reference(field(argument, 'type')),
                    ...(defaultValue !== undefined ? {defaultValue: typeof defaultValue === 'string' ? text(defaultValue) : defaultValue} : {}),
                    ...(menu !== undefined ? {menu: text(menu)} : {}), unavailable});
            } else if (argumentsValue) missing.push('arguments');
            if (value.kind === 'object') for (const [k, v] of value.entries) {
                if (v.kind === 'unknown' && !missing.includes(k)) missing.push(k);
            }
            result.blocks.push({id: text(`${result.extensionId}_${opcode}`), opcode: text(opcode), text: blockText,
                type, typeReference: reference(field(value, 'blockType')), arguments: args,
                sourceRange: range(value.node), unavailable: missing, runnable: false});
        }
        const menus = field(info, 'menus');
        if (menus?.kind === 'object') for (const [name, menu] of menus.entries) {
            tick();
            const itemsValue = menu.kind === 'array' ? menu : field(menu, 'items');
            const items: PreviewMenu['items'] = [];
            const missing: string[] = [];
            if (itemsValue?.kind === 'array') for (const item of itemsValue.items.slice(0, cap.blocks)) {
                const v = primitive(item.kind === 'object' ? field(item, 'value') : item);
                const label = item.kind === 'object' ? stringValue(field(item, 'text')) : typeof v === 'string' ? v : undefined;
                if (v === undefined || label === undefined) {missing.push('dynamic item'); continue;}
                items.push({text: text(label), value: typeof v === 'string' ? text(v) : v});
            } else missing.push('items (dynamic menu hook or expression; never called)');
            const acceptReporters = primitive(field(menu, 'acceptReporters'));
            result.menus.push({name: text(name), items, dynamic: missing.length > 0,
                ...(typeof acceptReporters === 'boolean' ? {acceptReporters} : {}), unavailable: [...new Set(missing)]});
        } else if (menus) diagnose('MENUS_UNAVAILABLE', 'menus is not a supported literal object.', menus.node);
        diagnose('SOURCE_ONLY', 'Static source preview: imported enum values, runtime hooks, translations and palette effects were not executed.');
        result.confidence = result.blocks.length ? 'partial' : 'unknown';
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown parse/extraction failure';
        const code = ['AST_LIMIT', 'STEP_LIMIT', 'DEPTH_LIMIT'].includes(message) ? message : 'PARSE_OR_EXTRACTION_UNAVAILABLE';
        // Never return a deceptively complete prefix when the global analysis budget is exhausted.
        result.blocks = []; result.menus = []; result.confidence = 'unknown';
        diagnose(code, code === message ? 'Static preview analysis limit exceeded.' : 'Source could not be conservatively parsed/extracted.');
    }
    return result;
}
