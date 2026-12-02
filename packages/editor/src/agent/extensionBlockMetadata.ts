/** Data-only projection of metadata already registered in runtime._blockInfo.
 * No extension methods, Blockly factories, formatters, menu functions or accessors are called.
 * Registration/preparation may have executed extension code before this reader is called.
 * This is not an executable/DSL schema and does not establish that an opcode is runnable.
 */
export type MetadataScalar = string | number | boolean | null;
export type MetadataValue = MetadataScalar | MetadataValue[] | {[key: string]: MetadataValue};
export interface ArgumentDescriptor {
    type?: string;
    defaultValue?: MetadataValue;
    menu?: string;
    [key: string]: MetadataValue | undefined;
}
export interface MenuDescriptor {
    dynamic: boolean;
    items: MetadataValue[] | null;
    acceptReporters?: boolean;
    /** Other own data metadata, never a callback. */
    metadata?: Record<string, MetadataValue>;
}
export interface BlockDescriptor {
    /** Fully qualified by the exact category ID, not by splitting on underscores. */
    opcode: string;
    localOpcode: string;
    blockType?: string;
    shape?: string;
    /** Locale map or unresolved message descriptor (for example {id, default}). */
    text?: string | Record<string, string>;
    arguments?: Record<string, ArgumentDescriptor>;
    branchCount?: number;
    terminal?: boolean;
    hideFromPalette?: boolean;
    /** Argument name -> local menu name, also retained in arguments[name].menu. */
    menus?: Record<string, string>;
    metadata?: Record<string, MetadataValue>;
    source: 'runtime';
    /** Intentionally absent: loaded/runnable checks belong to the caller. */
    runnable?: boolean;
}
export interface RuntimeExtensionBlocks {
    /** An exact, own-data category ID exists, even if some of its metadata is unusable. */
    available: boolean;
    blocks: BlockDescriptor[];
    menus: Record<string, MenuDescriptor>;
    /** False for unavailable metadata, unsafe/unsupported data, dynamic fields or truncation. */
    complete: boolean;
    diagnostics: string[];
}

const LIMIT = {entries: 5000, blocks: 1000, args: 100, menus: 1000, items: 1000,
    text: 1024, key: 128, depth: 6, diagnostics: 64, bytes: 2 * 1024 * 1024};
const BLOCK_TYPES = new Set(['command', 'reporter', 'Boolean', 'hat', 'event', 'conditional', 'loop']);
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const BLOCK_FIELDS = new Set(['opcode', 'blockType', 'shape', 'text', 'arguments', 'branchCount',
    'terminal', 'hideFromPalette', 'func', 'callFunc']);
const OMIT = Symbol('omitted');
const record = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
const objectLike = (value: unknown): value is object => value !== null && typeof value === 'object';

/** Own-property descriptors are the only way this reader retrieves runtime values.
 * Proxy descriptor/ownKeys traps cannot be prevented in JavaScript; failures are caught.
 */
export function readRuntimeExtensionBlocks(runtime: unknown, extensionId: string): RuntimeExtensionBlocks {
    const result: RuntimeExtensionBlocks = {
        available: false, blocks: [], menus: record<MenuDescriptor>(), complete: true, diagnostics: []
    };
    let entries = 0;
    let bytes = 1024; // Reserve envelope space; diagnostics have a separate bounded reserve below.
    let cappedDiagnostics = false;
    const active = new WeakSet<object>();
    const warn = (message: string) => {
        result.complete = false;
        if (result.diagnostics.length < LIMIT.diagnostics - 1) result.diagnostics.push(message.slice(0, 256));
        else if (!cappedDiagnostics) {
            cappedDiagnostics = true;
            result.diagnostics.push('Further diagnostics omitted (diagnostic cap).');
        }
    };
    const pathKey = (key: string) => key.slice(0, LIMIT.key);
    const own = (value: unknown, key: string, path: string): unknown => {
        if (!objectLike(value)) return undefined;
        try {
            const descriptor = Object.getOwnPropertyDescriptor(value, key);
            if (descriptor) {
                if ('value' in descriptor) return descriptor.value;
                warn(`${path}: accessor ignored without invocation.`);
                return OMIT;
            }
            // Report inherited metadata without ever reading its value or invoking it.
            let prototype = Object.getPrototypeOf(value);
            for (let depth = 0; prototype && depth < 8; depth++) {
                if (Object.getOwnPropertyDescriptor(prototype, key)) {
                    warn(`${path}: inherited property ignored.`);
                    return OMIT;
                }
                prototype = Object.getPrototypeOf(prototype);
            }
        } catch {
            warn(`${path}: property descriptor unavailable.`);
            return OMIT;
        }
        return undefined;
    };
    const keys = (value: object, path: string, cap: number): string[] => {
        const names: string[] = [];
        try {
            for (const key of Reflect.ownKeys(value)) {
                const descriptor = Object.getOwnPropertyDescriptor(value, key);
                if (!descriptor || !descriptor.enumerable) continue;
                if (typeof key !== 'string') {
                    warn(`${path}: symbol metadata ignored.`);
                    continue;
                }
                if (UNSAFE_KEYS.has(key) || key.length > LIMIT.key) {
                    warn(`${path}: unsafe or overlong metadata key ignored.`);
                    continue;
                }
                if (names.length >= cap || entries >= LIMIT.entries) {
                    warn(`${path}: metadata entry cap reached.`);
                    break;
                }
                entries++;
                names.push(key);
            }
            // Enumeration never imports prototype data. Still flag enumerable inherited
            // metadata so its omission cannot silently produce complete:true.
            let prototype = Object.getPrototypeOf(value);
            for (let depth = 0; prototype && depth < 8; depth++) {
                let inspected = 0;
                for (const key of Reflect.ownKeys(prototype)) {
                    if (++inspected > LIMIT.entries) { warn(`${path}: inherited metadata inspection capped.`); break; }
                    const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
                    if (descriptor?.enumerable && !Object.getOwnPropertyDescriptor(value, key)) {
                        warn(`${path}: inherited ${descriptor.get || descriptor.set ? 'accessor' : 'data'} metadata ignored.`);
                        break;
                    }
                }
                prototype = Object.getPrototypeOf(prototype);
            }
            if (prototype) warn(`${path}: prototype inspection depth capped.`);
        } catch { warn(`${path}: metadata cannot be enumerated.`); }
        return names;
    };
    const string = (value: unknown, path: string): string | undefined => {
        if (typeof value !== 'string') {
            if (value !== undefined && value !== OMIT) warn(`${path}: expected a data string.`);
            return undefined;
        }
        if (value.length > LIMIT.text) {
            warn(`${path}: string truncated to ${LIMIT.text} characters.`);
            return value.slice(0, LIMIT.text);
        }
        return value;
    };
    const isArray = (value: unknown, path: string): boolean => {
        try { return Array.isArray(value); }
        catch { warn(`${path}: array identity unavailable (possibly revoked proxy).`); return false; }
    };
    const arrayLength = (value: unknown, path: string, cap: number): number | undefined => {
        if (!isArray(value, path)) {
            if (value !== OMIT) warn(`${path}: expected a metadata array.`);
            return undefined;
        }
        const length = own(value, 'length', `${path}.length`);
        if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0) {
            warn(`${path}: unusable array length.`);
            return undefined;
        }
        if (length > cap) warn(`${path}: array truncated to ${cap} entries.`);
        return Math.min(length, cap);
    };
    const project = (value: unknown, path: string, depth = 0): MetadataValue | typeof OMIT => {
        if (value === OMIT) return OMIT;
        if (value === null || typeof value === 'boolean') return value;
        if (typeof value === 'string') return string(value, path) ?? OMIT;
        if (typeof value === 'number' && Number.isFinite(value)) return value;
        if (!objectLike(value)) {
            warn(`${path}: non-data value ignored.`);
            return OMIT;
        }
        if (depth >= LIMIT.depth || active.has(value)) {
            warn(`${path}: cyclic or over-depth metadata ignored.`);
            return OMIT;
        }
        active.add(value);
        let output: MetadataValue;
        if (isArray(value, path)) {
            const length = arrayLength(value, path, LIMIT.items) ?? 0;
            const items: MetadataValue[] = [];
            for (let index = 0; index < length; index++) {
                if (entries++ >= LIMIT.entries) { warn(`${path}: metadata entry cap reached.`); break; }
                const item = project(own(value, String(index), `${path}[${index}]`), `${path}[${index}]`, depth + 1);
                // Preserve positions when a static item is unsafe or missing.
                items.push(item === OMIT ? null : item);
            }
            output = items;
        } else {
            const data = record<MetadataValue>();
            for (const key of keys(value, path, LIMIT.entries)) {
                const item = project(own(value, key, `${path}.${pathKey(key)}`), `${path}.${pathKey(key)}`, depth + 1);
                if (item !== OMIT) data[key] = item;
            }
            output = data;
        }
        active.delete(value);
        return output;
    };
    const fits = (value: unknown, path: string): boolean => {
        // Only our own safe clones reach stringify: no runtime toJSON/getters can run.
        const size = new TextEncoder().encode(JSON.stringify(value)).length;
        if (bytes + size > LIMIT.bytes - LIMIT.diagnostics * 1024) {
            warn(`${path}: output byte cap reached.`);
            return false;
        }
        bytes += size;
        return true;
    };
    const boolField = (value: unknown, key: string, path: string): boolean | undefined => {
        const field = own(value, key, `${path}.${key}`);
        if (typeof field === 'boolean') return field;
        if (field !== undefined && field !== OMIT) warn(`${path}.${key}: expected boolean data.`);
        return undefined;
    };

    if (typeof extensionId !== 'string' || !extensionId || extensionId.length > LIMIT.key) {
        warn('extensionId: expected a non-empty exact ID of at most 128 characters.');
        return result;
    }
    const categories = own(runtime, '_blockInfo', 'runtime._blockInfo');
    const categoryCount = arrayLength(categories, 'runtime._blockInfo', LIMIT.entries);
    if (categoryCount === undefined) return result;
    let category: object | undefined;
    for (let index = 0; index < categoryCount; index++) {
        const candidate = own(categories, String(index), `runtime._blockInfo[${index}]`);
        if (!objectLike(candidate)) continue;
        if (own(candidate, 'id', `category[${index}].id`) === extensionId) {
            if (category) warn('Duplicate exact category IDs: only the first category is projected.');
            else category = candidate;
        }
    }
    if (!category) {
        warn('No existing own-data runtime category matches the exact extension ID.');
        return result;
    }
    result.available = true;
    const menuInfo = own(category, 'menuInfo', 'category.menuInfo');
    if (objectLike(menuInfo) && !isArray(menuInfo, 'category.menuInfo')) {
        for (const name of keys(menuInfo, 'category.menuInfo', LIMIT.menus)) {
            const path = `menu.${pathKey(name)}`;
            const raw = own(menuInfo, name, path);
            let items: unknown = raw;
            const menu: MenuDescriptor = {dynamic: false, items: null};
            if (objectLike(raw) && !isArray(raw, path)) {
                items = own(raw, 'items', `${path}.items`);
                const acceptReporters = boolField(raw, 'acceptReporters', path);
                if (acceptReporters !== undefined) menu.acceptReporters = acceptReporters;
                const extra = record<MetadataValue>();
                for (const key of keys(raw, path, LIMIT.entries)) {
                    if (key === 'items' || key === 'acceptReporters') continue;
                    const value = project(own(raw, key, `${path}.${pathKey(key)}`), `${path}.${pathKey(key)}`);
                    if (value !== OMIT) extra[key] = value;
                }
                if (Object.keys(extra).length) menu.metadata = extra;
            }
            if (typeof items === 'function' || typeof items === 'string') {
                menu.dynamic = true;
                warn(`${path}: dynamic menu items unresolved; function not invoked.`);
            } else if (isArray(items, `${path}.items`)) {
                const projected = project(items, `${path}.items`);
                if (Array.isArray(projected)) menu.items = projected;
            } else {
                if (items !== OMIT) warn(`${path}: unavailable or unsupported menu items.`);
            }
            if (!fits({[name]: menu}, path)) break;
            result.menus[name] = menu;
        }
    } else if (menuInfo !== undefined && menuInfo !== OMIT) warn('category.menuInfo: expected a data record.');

    const blocks = own(category, 'blocks', 'category.blocks');
    const count = arrayLength(blocks, 'category.blocks', LIMIT.blocks);
    if (count === undefined) return result;
    const seen = new Set<string>();
    for (let index = 0; index < count; index++) {
        if (entries >= LIMIT.entries) { warn('category.blocks: metadata entry cap reached.'); break; }
        const path = `block[${index}]`;
        const converted = own(blocks, String(index), path);
        const info = own(converted, 'info', `${path}.info`);
        if (typeof info === 'string') { warn(`${path}: palette label/separator ignored (not a block).`); continue; }
        if (!objectLike(info) || isArray(info, `${path}.info`)) {
            if (info !== OMIT) warn(`${path}: unavailable block metadata ignored.`);
            continue;
        }
        const blockType = string(own(info, 'blockType', `${path}.blockType`), `${path}.blockType`);
        if (!blockType || !BLOCK_TYPES.has(blockType)) {
            warn(`${path}: unsupported/non-block type ${blockType ?? '(missing)'} ignored.`);
            continue;
        }
        const rawOpcode = own(info, 'opcode', `${path}.opcode`);
        // Never truncate identifiers into a different opcode.
        if (typeof rawOpcode !== 'string' || !rawOpcode || rawOpcode.length > LIMIT.key) {
            warn(`${path}: missing, unsafe or overlong local opcode ignored.`);
            continue;
        }
        const opcode = `${extensionId}_${rawOpcode}`;
        if (seen.has(opcode)) { warn(`${path}: duplicate opcode ignored.`); continue; }
        seen.add(opcode);
        const block: BlockDescriptor = {opcode, localOpcode: rawOpcode, blockType, source: 'runtime'};
        const shape = string(own(info, 'shape', `${path}.shape`), `${path}.shape`);
        if (shape !== undefined) block.shape = shape;
        const text = own(info, 'text', `${path}.text`);
        if (typeof text === 'string') block.text = string(text, `${path}.text`);
        else if (objectLike(text) && !isArray(text, `${path}.text`)) {
            const locales = record<string>();
            for (const key of keys(text, `${path}.text`, LIMIT.args)) {
                const value = string(own(text, key, `${path}.text.${pathKey(key)}`), `${path}.text.${pathKey(key)}`);
                if (value !== undefined) locales[key] = value;
            }
            block.text = locales;
            if (Object.getOwnPropertyDescriptor(locales, 'id')) warn(`${path}.text: message descriptor retained unresolved.`);
        } else if (text !== undefined && text !== OMIT) warn(`${path}.text: unsupported text retained in metadata only.`);
        const branchCount = own(info, 'branchCount', `${path}.branchCount`);
        if (typeof branchCount === 'number' && Number.isSafeInteger(branchCount) && branchCount >= 0)
            block.branchCount = branchCount;
        else if (branchCount !== undefined && branchCount !== OMIT) warn(`${path}.branchCount: invalid branch count ignored.`);
        for (const key of ['terminal', 'hideFromPalette'] as const) {
            const value = boolField(info, key, path);
            if (value !== undefined) block[key] = value;
        }
        const args = own(info, 'arguments', `${path}.arguments`);
        if (objectLike(args) && !isArray(args, `${path}.arguments`)) {
            const projectedArgs = record<ArgumentDescriptor>();
            const refs = record<string>();
            for (const name of keys(args, `${path}.arguments`, LIMIT.args)) {
                const argPath = `${path}.arguments.${pathKey(name)}`;
                const raw = own(args, name, argPath);
                if (!objectLike(raw) || isArray(raw, argPath)) { warn(`${argPath}: expected argument data record.`); continue; }
                const data = project(raw, argPath);
                if (data === OMIT || !objectLike(data) || Array.isArray(data)) continue;
                const arg = data as ArgumentDescriptor;
                for (const key of ['type', 'menu', 'defaultValue']) {
                    if (Object.getOwnPropertyDescriptor(arg, key)) continue;
                    const field = own(raw, key, `${argPath}.${key}`);
                    if (field !== undefined && field !== OMIT) {
                        const projected = project(field, `${argPath}.${key}`);
                        if (projected !== OMIT) arg[key] = projected;
                    }
                }
                for (const key of ['type', 'menu']) {
                    if (arg[key] !== undefined && typeof arg[key] !== 'string') {
                        delete arg[key];
                        warn(`${argPath}.${key}: expected string data.`);
                    }
                }
                projectedArgs[name] = arg;
                if (typeof arg.menu === 'string') {
                    refs[name] = arg.menu;
                    if (!Object.getOwnPropertyDescriptor(result.menus, arg.menu)) warn(`${argPath}: referenced menu metadata unavailable.`);
                }
            }
            block.arguments = projectedArgs;
            if (Object.keys(refs).length) block.menus = refs;
        } else if (args !== undefined && args !== OMIT) warn(`${path}.arguments: expected argument data record.`);
        const extra = record<MetadataValue>();
        for (const key of keys(info, path, LIMIT.entries)) {
            if (BLOCK_FIELDS.has(key)) continue;
            const value = project(own(info, key, `${path}.${pathKey(key)}`), `${path}.${pathKey(key)}`);
            if (value !== OMIT) extra[key] = value;
        }
        // Multiline VM text is real metadata, not a locale map: preserve it without inventing DSL syntax.
        if (isArray(text, `${path}.text`)) {
            const value = project(text, `${path}.text`);
            if (value !== OMIT) extra.text = value;
        }
        if (Object.keys(extra).length) block.metadata = extra;
        if (!fits(block, path)) break;
        result.blocks.push(block);
    }
    return result;
}
