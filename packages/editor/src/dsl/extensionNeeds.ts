/**
 * 一段 DSL 文字需要作品里装什么：写入前的预检（write_file / apply_patch）、贴入前的预检、片段缩略图都靠它判断，
 * 不各写一份。
 *
 * 要点：必须**带着作品当前的 schema 解析**。装了「高级数据结构」的作品里，`store.set("k", 1)`、`o.push(1)`、
 * `JSON.stringify(o)` 是糖，不是扩展调用；不带 schema 解析时解析器看不到这个扩展，会把这些写法当成
 * 名叫 `store` / `o` / `JSON` 的扩展的积木，随后去扩展库里找这些 id，找不到就把一页合法的代码拒掉。
 *
 * 判定：
 *  - 带 schema 解析后，操作码不在 schema 里的，才算缺扩展（`FurryR.NotJS_run`）；
 *  - 作品里没有「高级数据结构」时，糖的根名（`store` / `ads` / `JSON` / `Object` / `Array` / `Set`）和已声明变量上的
 *    糖方法（`o.has("a")`、`o.push(1)`）不是缺某个扩展，而是缺「高级数据结构」本身：单列在 `sugar` 里，调用方据此报
 *    「需要安装高级数据结构」，而不是「扩展库里找不到 store」。
 */
import {parseDsl, type Call, type ParseResult, type Value} from './parser';
import {CORE_CATEGORIES, extensionIdsInSchema, extensionOfOpcode} from './extensionIds';
import {SUGAR_METHOD_NAMES, SUGAR_NAMESPACES} from './sugar/moreDataTypesSyntax';
import {moreDataTypesIds} from './sugar/moreDataTypes';

type Schema = Record<string, {shape: string; category?: string; extension?: {id?: string}}>;

/** 项目里已有的变量 / 列表名（没在文件里声明也能当变量用） */
export interface KnownNames {variables: ReadonlySet<string>; lists: ReadonlySet<string>}

/** 带着 schema 解析：贴入判断、缩略图、预检共用这一个入口 */
export const parseWithSchema = (source: string, schema: Schema, known?: KnownNames): ParseResult =>
    parseDsl(source, {schema, ...(known ? {known} : {})});

export interface DslNeeds {
    /** 缺的扩展：扩展 id → 操作码 */
    missing: Map<string, string[]>;
    /** 作品里没有「高级数据结构」却用了它的写法：`store.set`、`o.has` …… */
    sugar: string[];
}

const walk = (value: Value | undefined, visit: (call: Call) => void): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
        value.forEach(item => walk(item, visit));
        return;
    }
    if ('opcode' in value && typeof (value as Call).opcode === 'string') {
        const call = value as Call;
        visit(call);
        Object.values(call.args ?? {}).forEach(item => walk(item, visit));
        (call.positions ?? []).forEach(item => walk(item, visit));
        (call.body ?? []).forEach(item => walk(item, visit));
        return;
    }
    Object.values(value).forEach(item => walk(item, visit));
};

/** 这段文字需要的扩展，见文件头 */
export const dslExtensionNeeds = (source: string, schema: Schema, knownIds?: Iterable<string>,
    known?: KnownNames): DslNeeds => {
    const ids = new Set<string>([...extensionIdsInSchema(schema as never), ...(knownIds ?? [])]);
    const hasMdt = moreDataTypesIds(schema).length > 0;
    const parsed = parseWithSchema(source, schema, known);
    const bound = new Set<string>([...(known?.variables ?? []), ...(known?.lists ?? []),
        ...parsed.declarations.map(item => item.identifier)]);
    const missing = new Map<string, string[]>();
    const sugar: string[] = [];
    const visit = (call: Call): void => {
        const opcode = call.opcode;
        if (opcode.startsWith('@') || schema[opcode] || opcode === 'procedures_definition' || opcode === 'data_set' ||
            opcode === 'data_change') return;
        // 文字里写的扩展 id 最准（id 带下划线时，没装的扩展光看操作码拆不出它的 id）；没有再按已知 id 的最长前缀
        const ext = call.extensionId ?? extensionOfOpcode(opcode, ids);
        if (CORE_CATEGORIES.has(ext) && !ids.has(ext)) return;
        const name = opcode.slice(ext.length + 1);
        // 糖：根名是 store / ads / JSON……，或者接收者是已声明的变量 / 列表（`o.has("a")`）
        const sugarRoot = (SUGAR_NAMESPACES as readonly string[]).includes(ext) && !ids.has(ext);
        const sugarReceiver = bound.has(ext) && !ids.has(ext);
        if (sugarRoot || sugarReceiver) {
            // 变量上的非糖方法（`x.foo()`）不是缺扩展，交给编译器报「不认识」
            if (sugarRoot || SUGAR_METHOD_NAMES.has(name)) {
                const label = `${ext}.${name}`;
                if (!hasMdt && !sugar.includes(label)) sugar.push(label);
            }
            return;
        }
        const list = missing.get(ext) ?? [];
        if (!list.includes(opcode)) list.push(opcode);
        missing.set(ext, list);
    };
    parsed.scripts.forEach(script => script.forEach(call => walk(call, visit)));
    return {missing, sugar};
};

/** 作品里所有角色 / 舞台上的变量名和列表名（vm 是 scratch-vm 的 VirtualMachine）：预检按名字认「这是接收者变量，不是扩展 id」 */
export const projectNamesOf = (vm: unknown): KnownNames => {
    const variables = new Set<string>();
    const lists = new Set<string>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const targets: any[] = (vm as any)?.runtime?.targets ?? [];
    for (const target of targets) {
        for (const item of Object.values(target?.variables ?? {}) as Array<{type?: string; name?: unknown}>) {
            if (item?.type === 'list') lists.add(String(item.name));
            else if (!item?.type) variables.add(String(item?.name));
        }
    }
    return {variables, lists};
};
