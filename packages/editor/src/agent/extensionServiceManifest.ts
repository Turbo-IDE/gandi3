import {parse, tokenizer, type AnyNode, type ObjectExpression, type Property} from 'acorn';
import {sha256} from './sha256';

/** These limits apply to untrusted fetched text, not an executable service/module. */
export const SERVICE_MANIFEST_LIMITS = Object.freeze({
    sourceBytes: 2 * 1024 * 1024, astNodes: 200_000, tokens: 200_000, parseDepth: 96,
    tokenRun: 256, entries: 1000,
    textLength: 16_384, dataNodes: 100_000, depth: 64, authors: 64
});
export interface ServiceManifestEntry {
    id: string;
    serviceKey?: string;
    name?: string;
    description?: string;
    docURL?: string;
    tags?: string[];
    hidden?: boolean;
    bluetoothRequired?: boolean;
    internetConnectionRequired?: boolean;
    authors: {name: string; url?: string}[];
    l10n: Record<string, Record<string, string>>;
    names: Record<string, string>;
    descriptions: Record<string, string>;
    docURLs: Record<string, string>;
    chunkIds: number[];
    sourceUrl?: string;
    sourceUrls: string[];
    /** False for metadata observed inside a helper call; its result is never assumed. */
    metadataComplete: boolean;
}
export interface ServiceManifestExtraction {
    entries: ServiceManifestEntry[];
    complete: boolean;
    status: 'complete' | 'partial';
    /** Content identity, not a trust/signature assertion. Empty only for oversized input. */
    sourceVersion: string;
    astNodeCount: number;
    chunkUrls: {chunkId: number; name?: string; sourceUrl: string}[];
    /** Observed exported-default lazy-loader chunks. Callers may fetch bounded TEXT only. */
    manifestSourceUrls: string[];
    diagnostics: string[];
}
type Data = null | boolean | number | string | Data[] | {[key: string]: Data};
const UNKNOWN = Symbol('nonliteral');
type Static = Data | typeof UNKNOWN;
interface Scope {parent?: Scope; bindings: Map<string, AnyNode | null>; writes: Set<string>}
interface IndexedNode {node: AnyNode; scope: Scope; parent?: AnyNode}
const dictionary = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
const hasOwn = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);
const isRecord = (value: Static): value is {[key: string]: Data} =>
    value !== UNKNOWN && value !== null && typeof value === 'object' && !Array.isArray(value);
const isFunction = (node: AnyNode): boolean =>
    node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression' || node.type === 'FunctionDeclaration';
const children = (node: AnyNode): AnyNode[] => {
    const out: AnyNode[] = [];
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
            for (const child of value) if (child && typeof child === 'object' && typeof child.type === 'string') out.push(child as AnyNode);
        } else if (value && typeof value === 'object' && 'type' in value && typeof value.type === 'string') out.push(value as AnyNode);
    }
    return out;
};
const literalKey = (node: AnyNode): string | undefined => {
    if (node.type === 'Identifier') return node.name;
    if (node.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number')) return String(node.value);
    return undefined;
};
const properties = (node: ObjectExpression): Map<string, Property> => {
    const map = new Map<string, Property>();
    for (const property of node.properties) {
        if (property.type !== 'Property' || property.kind !== 'init' || property.method || property.computed) continue;
        const key = literalKey(property.key);
        if (key !== undefined) map.set(key, property);
    }
    return map;
};
const memberName = (node: AnyNode): string | undefined => node.type === 'MemberExpression' ?
    (node.computed ? (node.property.type === 'Literal' ? literalKey(node.property) : undefined) : literalKey(node.property)) : undefined;
const memberRoot = (node: AnyNode): string | undefined => {
    if (node.type === 'Identifier') return node.name;
    if (node.type === 'MemberExpression') return memberRoot(node.object);
    return undefined;
};
const returned = (node: AnyNode): AnyNode | undefined => {
    if (node.type === 'ArrowFunctionExpression' && node.expression) return node.body;
    if ((node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression' || node.type === 'FunctionDeclaration') &&
        node.body.type === 'BlockStatement' && node.body.body.length === 1 &&
        node.body.body[0].type === 'ReturnStatement') return node.body.body[0].argument ?? undefined;
    return undefined;
};

/**
 * Parse only. Never imports/executes source, calls service factories, or consults the VM.
 * Partial rows are syntactic metadata evidence, NOT claims about dynamic factory results.
 * For split webpack services, callers can pass bootstrap + '\n' + fetched catalogue text.
 */
export function extractServiceManifest(text: string, baseURL: string): ServiceManifestExtraction {
    const result: ServiceManifestExtraction = {entries: [], complete: false, status: 'partial', sourceVersion: '',
        astNodeCount: 0, chunkUrls: [], manifestSourceUrls: [], diagnostics: []};
    if (typeof text !== 'string' || text.length > SERVICE_MANIFEST_LIMITS.sourceBytes) {
        result.diagnostics.push('source-byte-limit'); return result;
    }
    const bytes = new TextEncoder().encode(text);
    if (bytes.length > SERVICE_MANIFEST_LIMITS.sourceBytes) {result.diagnostics.push('source-byte-limit'); return result;}
    result.sourceVersion = `sha256:${sha256(bytes)}`;
    let base: URL;
    try {
        base = new URL(baseURL);
        if (base.protocol !== 'https:' || base.username || base.password) throw new Error('invalid base');
    } catch {result.diagnostics.push('invalid-https-base-url'); return result;}
    let ast: AnyNode;
    try {
        // Bound tokenization before AST allocation as well as counting the resulting AST.
        let tokens = 0; let nesting = 0; let run = 0; let recursiveRun = 0;
        for (const token of tokenizer(text, {ecmaVersion: 'latest'})) {
            if (++tokens > SERVICE_MANIFEST_LIMITS.tokens) throw new Error('token-limit');
            const label = token.type.label;
            if (['(', '[', '{', '${'].includes(label)) {
                if (++nesting > SERVICE_MANIFEST_LIMITS.parseDepth) throw new Error('parse-depth-limit');
            } else if ([')', ']', '}'].includes(label)) nesting--;
            // Delimiters bound recursive expressions that otherwise need no bracket nesting:
            // unary/assignment/exponent chains, long member chains and conditional expressions.
            if (['(', ')', '[', ']', '{', '}', '${', ',', ';'].includes(label)) run = 0;
            else if (++run > SERVICE_MANIFEST_LIMITS.tokenRun) throw new Error('expression-token-limit');
            if ([';', '{', '}'].includes(label)) recursiveRun = 0;
            else if (['=>', '**', '=', '?'].includes(label) && ++recursiveRun > SERVICE_MANIFEST_LIMITS.parseDepth) {
                throw new Error('recursive-expression-limit');
            }
            if (label === 'eof') break;
        }
        ast = parse(text, {ecmaVersion: 'latest', sourceType: 'module'});
    } catch {result.diagnostics.push('syntax-or-token-limit'); return result;}
    const root: Scope = {bindings: new Map(), writes: new Set()};
    const index: IndexedNode[] = [];
    const scopes = new WeakMap<AnyNode, Scope>();
    const queue: IndexedNode[] = [{node: ast, scope: root}];
    while (queue.length) {
        const item = queue.pop()!;
        if (++result.astNodeCount > SERVICE_MANIFEST_LIMITS.astNodes) {
            result.diagnostics.push('ast-node-limit'); return result;
        }
        let scope = item.scope;
        if (isFunction(item.node)) {
            scope = {parent: scope, bindings: new Map(), writes: new Set()};
            if ('params' in item.node) for (const param of item.node.params) {
                if (param.type === 'Identifier') scope.bindings.set(param.name, null);
            }
        }
        scopes.set(item.node, scope); index.push({...item, scope});
        if (item.node.type === 'VariableDeclarator' && item.node.id.type === 'Identifier') {
            const name = item.node.id.name;
            scope.bindings.set(name, scope.bindings.has(name) ? null : item.node.init ?? null);
        }
        if (item.node.type === 'AssignmentExpression' || item.node.type === 'UpdateExpression') {
            const target = item.node.type === 'AssignmentExpression' ? item.node.left : item.node.argument;
            const name = memberRoot(target);
            if (name) scope.writes.add(name);
        }
        const next = children(item.node);
        for (let i = next.length - 1; i >= 0; i--) queue.push({node: next[i], scope, parent: item.node});
    }
    const nodesByScope = new Map<Scope, IndexedNode[]>();
    for (const item of index) {
        const list = nodesByScope.get(item.scope);
        if (list) list.push(item); else nodesByScope.set(item.scope, [item]);
    }
    // Index only webpack module tables contributed by a literal self chunk push.
    // Imported metadata is read from static export getters; no module is instantiated.
    const moduleById = new Map<number, AnyNode>();
    const ambiguousModules = new Set<number>();
    const moduleRuntime = new WeakMap<Scope, string>();
    const moduleIdByScope = new WeakMap<Scope, number>();
    for (const {node} of index) {
        if (node.type !== 'CallExpression' || memberName(node.callee) !== 'push' ||
            node.callee.type !== 'MemberExpression' || node.arguments.length !== 1 ||
            node.arguments[0].type !== 'ArrayExpression' || node.arguments[0].elements[1]?.type !== 'ObjectExpression') continue;
        const receiver = node.callee.object;
        if (receiver.type !== 'AssignmentExpression' || receiver.left.type !== 'MemberExpression' ||
            receiver.left.object.type !== 'Identifier' || receiver.left.object.name !== 'self' ||
            !memberName(receiver.left)?.startsWith('webpackChunk')) continue;
        for (const property of node.arguments[0].elements[1].properties) {
            if (property.type !== 'Property' || property.computed || !isFunction(property.value) ||
                !('params' in property.value) || property.value.params.length !== 3 ||
                property.value.params.some(param => param.type !== 'Identifier')) continue;
            const key = literalKey(property.key); const id = key && /^\d+$/.test(key) ? Number(key) : NaN;
            if (!Number.isSafeInteger(id)) continue;
            if (moduleById.has(id)) {ambiguousModules.add(id); moduleById.delete(id);}
            else if (!ambiguousModules.has(id)) moduleById.set(id, property.value);
            const scope = scopes.get(property.value);
            if (scope && property.value.params[2].type === 'Identifier') {
                moduleRuntime.set(scope, property.value.params[2].name); moduleIdByScope.set(scope, id);
            }
        }
    }
    const moduleExports = new Map<number, Map<string, AnyNode>>();
    for (const [id, module] of moduleById) {
        if (!('params' in module) || module.params[1].type !== 'Identifier') continue;
        const exportName = module.params[1].name;
        const scope = scopes.get(module)!;
        const runtime = moduleRuntime.get(scope);
        const table = new Map<string, AnyNode>();
        for (const item of nodesByScope.get(scope) ?? []) {
            const node = item.node;
            if ( node.type !== 'CallExpression' || memberName(node.callee) !== 'd' ||
                memberRoot(node.callee) !== runtime || node.arguments.length !== 2 ||
                node.arguments[0].type !== 'Identifier' || node.arguments[0].name !== exportName ||
                node.arguments[1].type !== 'ObjectExpression') continue;
            for (const [name, property] of properties(node.arguments[1])) {
                const target = returned(property.value);
                if (target && !table.has(name)) table.set(name, target);
                else table.delete(name);
            }
        }
        moduleExports.set(id, table);
    }
    let dataNodes = 0;
    let limited = false;
    const binding = (name: string, scope: Scope): AnyNode | undefined => {
        let current: Scope | undefined = scope;
        while (current) {
            if (current.writes.has(name)) return undefined;
            if (current.bindings.has(name)) return current.bindings.get(name) ?? undefined;
            current = current.parent;
        }
        return undefined;
    };
    const evaluate = (node: AnyNode | undefined, scope: Scope, depth = 0,
        parameters: ReadonlyMap<string, Data> = new Map()): Static => {
        if (!node) return UNKNOWN;
        if (++dataNodes > SERVICE_MANIFEST_LIMITS.dataNodes || depth > SERVICE_MANIFEST_LIMITS.depth) {
            limited = true; return UNKNOWN;
        }
        const next = (child: AnyNode | undefined): Static => evaluate(child, scopes.get(child!) ?? scope, depth + 1, parameters);
        switch (node.type) {
        case 'Literal':
            if (typeof node.value === 'string') return node.value.length <= SERVICE_MANIFEST_LIMITS.textLength ? node.value : UNKNOWN;
            return node.value === null || typeof node.value === 'boolean' ||
                (typeof node.value === 'number' && Number.isFinite(node.value)) ? node.value : UNKNOWN;
        case 'Identifier': {
            if (parameters.has(node.name)) return parameters.get(node.name)!;
            const value = binding(node.name, scope);
            return value ? next(value) : UNKNOWN;
        }
        case 'UnaryExpression': {
            const value = next(node.argument);
            if (value === UNKNOWN || (value !== null && typeof value === 'object')) return UNKNOWN;
            if (node.operator === '!') return !value;
            if (node.operator === '+' && typeof value === 'number') return value;
            if (node.operator === '-' && typeof value === 'number') return -value;
            if (node.operator === '~' && typeof value === 'number') return ~value;
            return UNKNOWN;
        }
        case 'BinaryExpression': {
            const left = next(node.left); const right = next(node.right);
            if (node.operator === '+' && (typeof left === 'string' || typeof left === 'number') &&
                (typeof right === 'string' || typeof right === 'number')) {
                const value = typeof left === 'string' || typeof right === 'string' ? String(left) + String(right) : left + right;
                return typeof value === 'string' && value.length > SERVICE_MANIFEST_LIMITS.textLength ? UNKNOWN : value;
            }
            if (typeof left !== 'number' || typeof right !== 'number') return UNKNOWN;
            const value = node.operator === '-' ? left - right : node.operator === '*' ? left * right :
                node.operator === '/' ? left / right : node.operator === '%' ? left % right : UNKNOWN;
            return typeof value === 'number' && Number.isFinite(value) ? value : UNKNOWN;
        }
        case 'LogicalExpression': {
            // Webpack's ({chunkId: name}[id] || id) has a provably missing own property.
            // Treat that absence only as a falsy branch, never stringify it as guessed data.
            if (node.operator === '||' && node.left.type === 'MemberExpression' && node.left.computed &&
                node.left.object.type === 'ObjectExpression') {
                const key = next(node.left.property);
                const table = properties(node.left.object);
                if ((typeof key === 'string' || typeof key === 'number') && table.size === node.left.object.properties.length &&
                    !table.has(String(key))) return next(node.right);
            }
            const left = next(node.left);
            if (left === UNKNOWN) {
                // The mirrored service bootstrap (scripts/sync-extension-service.mjs)
                // rewrites its public path to
                // `window.__TURBO_EXT_SERVICE_BASE__ || "./extensions-service/"`.
                // The injected global is exactly the left operand's fallback
                // purpose, so the literal right side is the static evidence.
                if (node.operator === '||' && node.left.type === 'MemberExpression' &&
                    node.left.object.type === 'Identifier' && node.left.object.name === 'window') {
                    const prop = node.left.property;
                    const propName = prop.type === 'Identifier' ? prop.name :
                        (prop.type === 'Literal' && typeof prop.value === 'string' ? prop.value : null);
                    if (propName === '__TURBO_EXT_SERVICE_BASE__') return next(node.right);
                }
                return UNKNOWN;
            }
            if (node.operator === '||') return left || next(node.right);
            if (node.operator === '&&') return left ? next(node.right) : left;
            if (node.operator === '??') return left === null ? next(node.right) : left;
            return UNKNOWN;
        }
        case 'ArrayExpression': {
            const values: Data[] = [];
            if (node.elements.length > 1000) return UNKNOWN;
            for (const element of node.elements) {
                const value = element ? next(element) : UNKNOWN;
                if (value === UNKNOWN) return UNKNOWN;
                values.push(value);
            }
            return values;
        }
        case 'ObjectExpression': {
            const values = dictionary<Data>();
            if (node.properties.length > 1000) return UNKNOWN;
            for (const property of node.properties) {
                if (property.type !== 'Property' || property.kind !== 'init' || property.method) return UNKNOWN;
                const keyValue = property.computed ? next(property.key) : literalKey(property.key);
                if (typeof keyValue !== 'string' && typeof keyValue !== 'number') return UNKNOWN;
                const key = String(keyValue);
                if (['__proto__', 'prototype', 'constructor'].includes(key) || hasOwn(values, key)) return UNKNOWN;
                const value = next(property.value);
                if (value === UNKNOWN) return UNKNOWN;
                values[key] = value;
            }
            return values;
        }
        case 'CallExpression': {
            // A literal JSON document is data, not JS. Parse with the local JSON parser,
            // then audit iteratively before exposing any value from the untrusted text.
            if (node.callee.type === 'MemberExpression' && memberName(node.callee) === 'parse' &&
                node.callee.object.type === 'Identifier' && node.callee.object.name === 'JSON' &&
                node.arguments.length === 1 && node.arguments[0].type === 'Literal' &&
                typeof node.arguments[0].value === 'string' && node.arguments[0].value.length <= SERVICE_MANIFEST_LIMITS.textLength) {
                try {
                    const data: unknown = JSON.parse(node.arguments[0].value);
                    const pending: {value: unknown; depth: number}[] = [{value: data, depth: 0}];
                    while (pending.length) {
                        const item = pending.pop()!;
                        if (++dataNodes > SERVICE_MANIFEST_LIMITS.dataNodes || item.depth > SERVICE_MANIFEST_LIMITS.depth) {
                            limited = true; return UNKNOWN;
                        }
                        if (typeof item.value === 'string' && item.value.length > SERVICE_MANIFEST_LIMITS.textLength) return UNKNOWN;
                        if (item.value && typeof item.value === 'object') {
                            const pairs = Object.entries(item.value);
                            if (pairs.length > 1000 || pairs.some(([key]) => ['__proto__', 'prototype', 'constructor'].includes(key))) return UNKNOWN;
                            for (const [, value] of pairs) pending.push({value, depth: item.depth + 1});
                        }
                    }
                    return data as Data;
                } catch {return UNKNOWN;}
            }
            // Syntax-only string concatenation, not a JS method invocation.
            if (node.callee.type !== 'MemberExpression' || memberName(node.callee) !== 'concat') return UNKNOWN;
            let value = next(node.callee.object);
            if (typeof value !== 'string') return UNKNOWN;
            for (const argument of node.arguments) {
                const suffix = next(argument);
                if (typeof suffix !== 'string' && typeof suffix !== 'number') return UNKNOWN;
                value += String(suffix);
                if (value.length > SERVICE_MANIFEST_LIMITS.textLength) return UNKNOWN;
            }
            return value;
        }
        case 'MemberExpression': {
            let receiver: AnyNode = node.object;
            const visited = new Set<AnyNode>();
            while (receiver.type === 'Identifier' && visited.size < SERVICE_MANIFEST_LIMITS.depth && !visited.has(receiver)) {
                visited.add(receiver);
                const target = binding(receiver.name, scopes.get(receiver) ?? scope);
                if (!target) break;
                receiver = target;
            }
            if (receiver.type === 'CallExpression' && receiver.callee.type === 'Identifier' &&
                moduleRuntime.get(scopes.get(receiver) ?? scope) === receiver.callee.name && receiver.arguments.length === 1 &&
                receiver.arguments[0].type === 'Literal' && typeof receiver.arguments[0].value === 'number') {
                const key = node.computed ? next(node.property) : literalKey(node.property);
                const target = typeof key === 'string' ? moduleExports.get(receiver.arguments[0].value)?.get(key) : undefined;
                return target ? evaluate(target, scopes.get(target) ?? scope, depth + 1, parameters) : UNKNOWN;
            }
            const object = next(node.object);
            const key = node.computed ? next(node.property) : literalKey(node.property);
            if (!isRecord(object) || (typeof key !== 'string' && typeof key !== 'number')) return UNKNOWN;
            return hasOwn(object, String(key)) ? object[String(key)] : UNKNOWN;
        }
        default: return UNKNOWN; // No execution, getters, constructors, templates or dynamic control flow.
        }
    };
    const stringValue = (node: AnyNode | undefined, scope: Scope): string | undefined => {
        const value = evaluate(node, scope); return typeof value === 'string' ? value : undefined;
    };
    const chunkAssignments = index.filter(({node}) => node.type === 'AssignmentExpression' && node.operator === '=' && memberName(node.left) === 'u');
    if (chunkAssignments.length > 16) {result.diagnostics.push('chunk-runtime-limit'); return result;}
    const chunkById = new Map<number, ServiceManifestExtraction['chunkUrls'][number]>();
    const conflicts = new Set<number>();
    for (const {node, scope} of chunkAssignments) {
        if (node.type !== 'AssignmentExpression' || node.left.type !== 'MemberExpression' || node.left.object.type !== 'Identifier') continue;
        const runtime = node.left.object.name;
        const factory = node.right;
        if (!isFunction(factory) || !('params' in factory) || factory.params.length !== 1 || factory.params[0].type !== 'Identifier') continue;
        const expression = returned(factory);
        if (!expression) continue;
        const publicPaths = index.filter(item => item.scope === scope && item.node.type === 'AssignmentExpression' &&
            memberName(item.node.left) === 'p' && memberRoot(item.node.left) === runtime);
        if (publicPaths.length !== 1 || publicPaths[0].node.type !== 'AssignmentExpression') continue;
        const path = stringValue(publicPaths[0].node.right, scope);
        if (path === undefined) continue;
        let publicURL: URL;
        try {
            publicURL = new URL(path, base);
            if (publicURL.origin !== base.origin || publicURL.username || publicURL.password ||
                publicURL.search || publicURL.hash || !publicURL.pathname.endsWith('/')) continue;
        } catch {continue;}
        const tables = index.filter(item => item.node.start >= expression.start && item.node.end <= expression.end &&
            item.node.type === 'ObjectExpression');
        const ids = new Set<number>();
        const names = new Map<number, string>();
        for (const table of tables) {
            if (table.node.type !== 'ObjectExpression') continue;
            for (const property of table.node.properties) {
                if (property.type !== 'Property' || property.computed) continue;
                const key = literalKey(property.key);
                if (!key || !/^\d+$/.test(key)) continue;
                const id = Number(key); if (!Number.isSafeInteger(id)) continue;
                ids.add(id);
                const value = stringValue(property.value, table.scope);
                if (value && /^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(value) && !/^[a-f0-9]+$/i.test(value)) names.set(id, value);
            }
        }
        for (const id of ids) {
            const pathValue = evaluate(expression, scopes.get(expression) ?? scope, 0, new Map([[factory.params[0].name, id]]));
            // No authority, query, escapes, backslashes, dot-segments or non-JS resources.
            if (typeof pathValue !== 'string' || !/^static\/js\/[a-zA-Z0-9_.-]+\.js$/.test(pathValue) || pathValue.includes('..')) continue;
            const sourceURL = new URL(pathValue, publicURL);
            if (sourceURL.origin !== base.origin || !sourceURL.pathname.startsWith(publicURL.pathname + 'static/js/')) continue;
            const record = {chunkId: id, name: names.get(id), sourceUrl: sourceURL.href};
            const previous = chunkById.get(id);
            if (previous && previous.sourceUrl !== record.sourceUrl) {conflicts.add(id); chunkById.delete(id);}
            else if (!conflicts.has(id)) chunkById.set(id, record);
        }
    }
    result.chunkUrls = [...chunkById.values()].sort((a, b) => a.chunkId - b.chunkId);
    const lazyChunks = (factory: AnyNode | undefined): number[] => {
        if (!factory || !isFunction(factory)) return [];
        const expression = returned(factory);
        if (!expression || expression.type !== 'CallExpression' || memberName(expression.callee) !== 'then' ||
            expression.callee.type !== 'MemberExpression' || expression.arguments.length !== 1) return [];
        const callback = expression.arguments[0];
        if (callback.type !== 'CallExpression' || memberName(callback.callee) !== 'bind' || callback.callee.type !== 'MemberExpression' ||
            callback.callee.object.type !== 'Identifier' || callback.arguments.length !== 2 ||
            callback.arguments[0].type !== 'Identifier' || callback.arguments[0].name !== callback.callee.object.name ||
            callback.arguments[1].type !== 'Literal' || typeof callback.arguments[1].value !== 'number') return [];
        const runtime = callback.callee.object.name;
        const loader = expression.callee.object;
        let calls: AnyNode[] = [loader];
        if (loader.type === 'CallExpression' && loader.callee.type === 'MemberExpression' && memberName(loader.callee) === 'all' &&
            loader.callee.object.type === 'Identifier' && loader.callee.object.name === 'Promise' && loader.arguments.length === 1 &&
            loader.arguments[0].type === 'ArrayExpression') calls = loader.arguments[0].elements.flatMap(n => n === null ? [] : [n]);
        const ids: number[] = [];
        for (const call of calls) {
            if (call.type !== 'CallExpression' || call.callee.type !== 'MemberExpression' || memberName(call.callee) !== 'e' ||
                call.callee.object.type !== 'Identifier' || call.callee.object.name !== runtime || call.arguments.length !== 1 ||
                call.arguments[0].type !== 'Literal' || typeof call.arguments[0].value !== 'number' ||
                !Number.isSafeInteger(call.arguments[0].value) || call.arguments[0].value < 0) return [];
            ids.push(call.arguments[0].value);
        }
        return [...new Set(ids)];
    };
    const resolve = (node: AnyNode): AnyNode => {
        const visited = new Set<AnyNode>();
        while (node.type === 'Identifier' && !visited.has(node) && visited.size < SERVICE_MANIFEST_LIMITS.depth) {
            visited.add(node);
            const value = binding(node.name, scopes.get(node) ?? root);
            if (!value) break;
            node = value;
        }
        return node;
    };
    const selectedModuleIds = new Set<number>();
    for (const {node} of index) {
        if (node.type !== 'CallExpression' || memberName(node.callee) !== 'bind' ||
            node.callee.type !== 'MemberExpression' || node.callee.object.type !== 'Identifier' ||
            node.arguments.length !== 2 || node.arguments[0].type !== 'Identifier' ||
            node.arguments[0].name !== node.callee.object.name || node.arguments[1].type !== 'Literal' ||
            typeof node.arguments[1].value !== 'number') continue;
        const runtime = node.callee.object.name;
        const scope = scopes.get(node);
        let ancestor = scope?.parent;
        while (ancestor && !chunkAssignments.some(item => item.scope === ancestor && item.node.type === 'AssignmentExpression' &&
            memberRoot(item.node.left) === runtime)) ancestor = ancestor.parent;
        if (ancestor) selectedModuleIds.add(node.arguments[1].value);
    }
    const exported: AnyNode[] = [];
    for (const {node, scope} of index) {
        if (node.type === 'ExportDefaultDeclaration') exported.push(node.declaration);
        if (node.type !== 'CallExpression' || node.arguments.length !== 2 || memberName(node.callee) !== 'd' ||
            node.callee.type !== 'MemberExpression' || node.callee.object.type !== 'Identifier' ||
            node.arguments[0].type !== 'Identifier' || node.arguments[1].type !== 'ObjectExpression') continue;
        const runtime = node.callee.object.name;
        const owner = nodesByScope.get(scope)?.find(item => isFunction(item.node))?.node;
        const moduleId = moduleIdByScope.get(scope);
        const webpackModule = moduleId !== undefined && !ambiguousModules.has(moduleId) &&
            (!selectedModuleIds.size || selectedModuleIds.has(moduleId)) && owner && 'params' in owner && owner.params.length === 3 &&
            owner.params[1].type === 'Identifier' && owner.params[1].name === node.arguments[0].name &&
            owner.params[2].type === 'Identifier' && owner.params[2].name === runtime;
        const bootstrap = chunkAssignments.some(item => item.scope === scope && item.node.type === 'AssignmentExpression' &&
            memberRoot(item.node.left) === runtime);
        if (!webpackModule && !bootstrap) continue;
        const getter = properties(node.arguments[1]).get('default')?.value;
        const target = getter ? returned(getter) : undefined;
        if (target) exported.push(resolve(target));
    }
    const literalRegistries = exported.map(resolve).map(node => returned(node) ?? node).map(resolve)
        .filter((node): node is ObjectExpression => node.type === 'ObjectExpression');
    const manifestChunks = new Set<number>();
    for (const target of exported) for (const id of lazyChunks(resolve(target))) manifestChunks.add(id);
    // Catalogue first, then other named chunks, then numeric dependencies. The network layer
    // can stop after the bounded catalogue fetch rather than visiting dependency bundles.
    result.manifestSourceUrls = [...manifestChunks].map(id => chunkById.get(id))
        .filter((item): item is NonNullable<typeof item> => item !== undefined)
        .sort((a, b) => Number(b.name === 'extensions') - Number(a.name === 'extensions') ||
            Number(Boolean(b.name)) - Number(Boolean(a.name)) || a.chunkId - b.chunkId)
        .map(item => item.sourceUrl);
    const candidates: {node: ObjectExpression; serviceKey?: string}[] = [];
    const attributed = new Set<AnyNode>();
    let indirectRegistry = false;
    const visitRegistry = (input: AnyNode, serviceKey?: string, depth = 0): void => {
        if (depth > SERVICE_MANIFEST_LIMITS.depth || attributed.size > SERVICE_MANIFEST_LIMITS.dataNodes) {limited = true; return;}
        const node = resolve(input);
        if (attributed.has(node)) return;
        attributed.add(node);
        if (node.type === 'ObjectExpression') {
            const row = properties(node);
            if (row.has('info') && row.has('Extension')) {candidates.push({node, serviceKey}); return;}
            for (const property of node.properties) {
                if (property.type === 'Property' && property.kind === 'init' && !property.computed && !property.method) {
                    visitRegistry(property.value, literalKey(property.key), depth + 1);
                } else if (property.type === 'SpreadElement') {indirectRegistry = true; visitRegistry(property.argument, undefined, depth + 1);}
            }
        } else if (node.type === 'CallExpression') {
            // Literal/alias operands of an exported merge are evidence only, NOT helper results.
            // For the compiled computed-property helper, the third argument is the contributed row.
            indirectRegistry = true;
            if (node.arguments.length === 3 && node.arguments[0].type === 'Identifier' &&
                node.arguments[1].type === 'MemberExpression' && memberName(node.arguments[1]) === 'extensionId') {
                visitRegistry(node.arguments[2], undefined, depth + 1);
            } else for (const argument of node.arguments) {
                if (argument.type !== 'SpreadElement') visitRegistry(argument, undefined, depth + 1);
            }
        } else if (node.type === 'SequenceExpression') {
            indirectRegistry = true;
            for (const expression of node.expressions) {
                if (expression.type === 'CallExpression') visitRegistry(expression, undefined, depth + 1);
                else if (expression.type === 'AssignmentExpression' && expression.operator === '=' &&
                    expression.right.type === 'ObjectExpression') visitRegistry(expression.right, undefined, depth + 1);
            }
        }
    };
    for (const target of exported) {
        const node = resolve(target);
        const value = isFunction(node) ? returned(node) : node;
        if (value && !lazyChunks(node).length) visitRegistry(value);
    }
    let skipped = 0;
    let incomplete = false;
    const seen = new Set<string>();
    const duplicateIds = new Set<string>();
    const emittedRows = new Set<AnyNode>();
    for (const {node, serviceKey: attributedKey} of candidates) {
        const scope = scopes.get(node) ?? root;
        const row = properties(node);
        if (!row.has('info') || !row.has('Extension')) continue;
        const infoNode = resolve(row.get('info')!.value);
        const wrapped = infoNode.type === 'CallExpression';
        const info = new Map<string, Property>();
        const staticInfo = dictionary<Data>();
        const infoVisited = new Set<AnyNode>();
        const collectInfo = (input: AnyNode, depth = 0): void => {
            if (depth > SERVICE_MANIFEST_LIMITS.depth) {limited = true; return;}
            const node = resolve(input);
            if (infoVisited.has(node)) return;
            infoVisited.add(node);
            if (node.type === 'ObjectExpression') {
                for (const [key, property] of properties(node)) info.set(key, property);
            } else if (node.type === 'CallExpression') {
                // Helper operands are evidence, never execution or a claim about the result.
                for (const argument of node.arguments) if (argument.type !== 'SpreadElement') collectInfo(argument, depth + 1);
            } else {
                const data = evaluate(node, scopes.get(node) ?? scope);
                if (isRecord(data)) for (const [key, value] of Object.entries(data)) staticInfo[key] = value;
            }
        };
        collectInfo(infoNode);
        const infoString = (key: string): string | undefined => {
            const data = info.has(key) ? stringValue(info.get(key)!.value, scope) : staticInfo[key];
            return typeof data === 'string' ? data : undefined;
        };
        const id = infoString('extensionId');
        if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id)) {skipped++; continue;}
        if (seen.has(id)) {duplicateIds.add(id); incomplete = true; continue;}
        seen.add(id);
        if (result.entries.length >= SERVICE_MANIFEST_LIMITS.entries) {limited = true; break;}
        let metadataComplete = !wrapped && infoNode.type === 'ObjectExpression' &&
            infoNode.properties.length === info.size && node.properties.length === row.size;
        const value = (key: string): string | undefined => {
            if (!info.has(key) && !hasOwn(staticInfo, key)) return undefined;
            const data = infoString(key); if (data === undefined) metadataComplete = false; return data;
        };
        const name = value('name'); const description = value('description');
        const docURL = value('doc') ?? value('docsURI') ?? value('docURL') ?? value('docUrl');
        const l10n = dictionary<Record<string, string>>();
        const localeNode = row.get('l10n')?.value;
        if (localeNode) {
            const data = evaluate(localeNode, scope);
            if (isRecord(data)) {
                for (const [locale, strings] of Object.entries(data)) {
                    if (strings !== null && typeof strings === 'object' && !Array.isArray(strings)) {
                        const filtered = dictionary<string>();
                        for (const [key, textValue] of Object.entries(strings)) {
                            if (typeof textValue === 'string') filtered[key] = textValue; else metadataComplete = false;
                        }
                        l10n[locale] = filtered;
                    } else metadataComplete = false;
                }
            } else metadataComplete = false;
        }
        const localized = (key: string | undefined): Record<string, string> => {
            const map = dictionary<string>();
            if (key !== undefined) for (const [locale, strings] of Object.entries(l10n)) if (hasOwn(strings, key)) map[locale] = strings[key];
            return map;
        };
        const authors: ServiceManifestEntry['authors'] = [];
        const appendAuthor = (data: Static): void => {
            if (!isRecord(data)) {metadataComplete = false; return;}
            const authorName = data.collaborator ?? data.name;
            const url = data.collaboratorURL ?? data.url;
            if (typeof authorName !== 'string') {metadataComplete = false; return;}
            if (authors.length >= SERVICE_MANIFEST_LIMITS.authors) {metadataComplete = false; return;}
            if (!authors.some(author => author.name === authorName && author.url === url)) authors.push({name: authorName, url: typeof url === 'string' ? url : undefined});
        };
        const authorNode = info.get('collaboratorList')?.value ?? info.get('authors')?.value;
        if (authorNode) {
            if (authorNode.type === 'ArrayExpression') for (const author of authorNode.elements) appendAuthor(author ? evaluate(author, scope) : UNKNOWN);
            else {const data = evaluate(authorNode, scope); if (Array.isArray(data)) data.forEach(appendAuthor); else metadataComplete = false;}
        }
        if (info.has('collaborator') || hasOwn(staticInfo, 'collaborator')) appendAuthor({collaborator: value('collaborator') ?? '', collaboratorURL: value('collaboratorURL') ?? ''});
        // The observed helper's additional literal author arguments are evidence, not helper output.
        const wrapper = row.get('info')!.value;
        if (wrapper.type === 'CallExpression') for (const argument of wrapper.arguments.slice(1)) {
            const data = evaluate(argument, scope); if (isRecord(data) && typeof data.collaborator === 'string') appendAuthor(data);
        }
        let tags: string[] | undefined;
        if (info.has('tags')) {
            const data = evaluate(info.get('tags')!.value, scope);
            if (Array.isArray(data) && data.every((tag): tag is string => typeof tag === 'string')) tags = data;
            else metadataComplete = false;
        }
        const chunkIds = lazyChunks(row.get('Extension')!.value);
        const sources = chunkIds.map(idValue => chunkById.get(idValue)).filter((item): item is NonNullable<typeof item> => item !== undefined);
        const namedSources = sources.filter(source => source.name);
        const primary = sources.length === 1 ? sources[0] : namedSources.length === 1 ? namedSources[0] : undefined;
        if (!chunkIds.length || sources.length !== chunkIds.length || !primary) metadataComplete = false;
        const serviceKey = attributedKey;
        const infoBoolean = (key: string): boolean | undefined => {
            const data = info.has(key) ? evaluate(info.get(key)!.value, scope) : staticInfo[key];
            return typeof data === 'boolean' ? data : undefined;
        };
        const hiddenNode = row.get('onlyVisibleOnShortcut')?.value;
        const hidden = hiddenNode ? evaluate(hiddenNode, scope) === true : undefined;
        result.entries.push({id, serviceKey, name, description, docURL, tags, authors, l10n, hidden,
            bluetoothRequired: infoBoolean('bluetoothRequired'), internetConnectionRequired: infoBoolean('internetConnectionRequired'),
            names: localized(name), descriptions: localized(description), docURLs: localized(docURL),
            chunkIds, sourceUrl: primary?.sourceUrl, sourceUrls: sources.map(source => source.sourceUrl), metadataComplete});
        emittedRows.add(node);
        if (!metadataComplete) incomplete = true;
    }
    if (duplicateIds.size) {
        result.entries = result.entries.filter(entry => !duplicateIds.has(entry.id));
        result.diagnostics.push('duplicate-extension-ids');
    }
    // Complete only for a directly exported literal registry with every own row audited.
    const registry = literalRegistries.length === 1 ? literalRegistries[0] : undefined;
    const registryComplete = registry && registry.properties.length === result.entries.length && registry.properties.every(property =>
        property.type === 'Property' && property.kind === 'init' && !property.computed && !property.method && emittedRows.has(property.value));
    result.complete = Boolean(registryComplete && !indirectRegistry && !skipped && !incomplete && !limited && result.entries.length);
    result.status = result.complete ? 'complete' : 'partial';
    if (limited) result.diagnostics.push('static-data-limit');
    if (skipped) result.diagnostics.push(`unextractable-rows:${skipped}`);
    if (!registryComplete) result.diagnostics.push('nonliteral-or-missing-exported-registry');
    if (incomplete) result.diagnostics.push('partial-metadata-or-chunk-mapping');
    return result;
}
