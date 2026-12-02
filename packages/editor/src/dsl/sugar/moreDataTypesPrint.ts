/**
 * 「高级数据结构」的 JavaScript 糖：积木 → 文字（printer 这一侧）。语法表在 moreDataTypesSyntax.ts，和解析器共用。
 *
 * 打印的铁律：积木 → 文字 → 积木，结构一字不差。所以每一条糖都先只看积木的形状决定「能不能写成糖」
 * （形状正好是解析器会编出来的那一种），决定了才去打印操作数、才标记 visited；写不成就返回 null，由打印器回退成块式
 * `moreDataTypes.xxx(...)`（块式调用永远无损）。判据集中在三类：
 *  - 只认标准形状：每个输入、字段都在，没有多余的，动态参数的 mutation 正好是槽数该有的样子；
 *  - 接收者（NAME_OR_OBJ）必须是积木：输入框里的文字是「临时数据名」，糖里不写；
 *  - 解析器会改变含义的组合（静态字面量、`+=` 接字符串、没加括号的成员链会折进路径……）一律回退。
 */
import type {VmBlock} from '../blocks';
import type {Schema} from '../compiler';
import {dynamicShape, mutationMatches, slotName} from '../dynamic';
import {dict} from '../safe';
import {moreDataTypesIds, MDT_VARIADIC} from './moreDataTypes';
import {CONFIG_COMMANDS, FIND_METHODS, isCanonicalNumber, isPropertyName, isStaticKey, JSON_PATH_DEFAULT, LIST_OP_METHODS, MERGE_METHODS,
    OBJECT_STATICS, PUSH_METHODS, SET_OPS, SOME_METHODS, SORT_BY_METHODS, TYPE_FUNCTIONS} from './moreDataTypesSyntax';

/** 打印好的一段表达式（和 printer.ts 里的 Printed 同形；chain：没加括号的成员链，会被解析器折进路径） */
export interface MdtPrinted {text: string; prec: number; str?: boolean; negated?: string; chain?: boolean}
type Slot = {bare?: boolean; boolean?: boolean | 'return'};

export interface MdtPrintApi {
    blocks: Record<string, VmBlock>;
    schema: Schema;
    visited: Set<string>;
    valueP: (id: string | null, depth: number, expected?: string, slot?: Slot) => MdtPrinted;
    hasComment: (block: VmBlock) => boolean;
    meaningfulMutation: (block: VmBlock) => boolean;
    /** 这个标识符正被当前 define 的形参占着 */
    blocked: (name: string) => boolean;
    /** 这块积木能不能写成带形参的回调（形状检查，不碰 visited）；计划交给 printCallback 打印 */
    callbackPlan: (block: VmBlock) => object | null;
    /** 打印回调：选形参名、进入作用域、打印回调体。loop：体里的 break / continue 写成语句；expression：lambda 体的打印方式 */
    printCallback: (plan: object, depth: number, options?: {loop?: boolean; expression?: (id: string | null, depth: number) => string}) =>
        {aliases: string[]; body: string; used: Set<string>};
}

export interface MdtPrinter {
    prefix: string;
    expression: (block: VmBlock, depth: number) => MdtPrinted | null;
    statement: (block: VmBlock, depth: number) => string | null;
    /** 这块积木会被解析器当成「对象」（变量、成员链、糖产出的对象 / 列表）：`x[i]` 对它们是属性访问，不是取字符 */
    objectLike: (id: string | null | undefined) => boolean;
    /** 这是不是高级数据结构的积木 */
    isMdtBlock: (id: string | null | undefined) => boolean;
}

const PRIMARY = 20;
const MEMBER = 18;
const UNARY = 16;
// 反查表：键是积木字段的值（用户能把它改成 `constructor` / `toString` / `__proto__`），必须是无原型字典，
// 查不到就返回 undefined，打印器据此回退成块式
const invert = (table: Record<string, string>): Record<string, string> =>
    dict(Object.fromEntries(Object.entries(table).map(([key, item]) => [item, key])));
const PUSH_BY_OP = invert(PUSH_METHODS);
const LIST_OP_BY_OP = invert(LIST_OP_METHODS);
const SORT_BY_OP = invert(SORT_BY_METHODS);
const MERGE_BY_OP = invert(MERGE_METHODS);
const TYPE_BY_OP: Record<string, string> = dict({list: 'Array.isArray', ...invert(TYPE_FUNCTIONS)});
const SET_BY_OP = invert(SET_OPS);
const SOME_BY_TYPE = invert(SOME_METHODS);
const FIND_BY_SHAPE = dict(Object.fromEntries(Object.entries(FIND_METHODS).map(([name, item]) => [`${item.menu}/${item.type}`, name])));
const CONFIG_BY_SUFFIX = dict(Object.fromEntries(Object.entries(CONFIG_COMMANDS).map(([name, item]) => [item.suffix, {name, ...item}])));

/** 这个 schema 里有高级数据结构就建一个糖打印器；没有返回 null */
export const createMdtPrinter = (api: MdtPrintApi): MdtPrinter | null => {
    const [prefix] = moreDataTypesIds(api.schema);
    if (prefix === undefined) return null;
    const {blocks, schema, visited} = api;
    const suffixOf = (block: VmBlock): string | null => block.opcode.startsWith(`${prefix}_`) ? block.opcode.slice(prefix.length + 1) : null;
    const isMdt = (id: string | null | undefined, suffix?: string): boolean => {
        const block = id ? blocks[id] : undefined;
        const name = block ? suffixOf(block) : null;
        return name !== null && (suffix === undefined || name === suffix);
    };
    const wrapMember = (item: MdtPrinted): string => item.prec >= MEMBER && !/^-?(?:\d|\.\d)/.test(item.text) ? item.text : `(${item.text})`;
    const fold = (item: MdtPrinted): string => item.chain ? `(${item.text})` : wrapMember(item);

    // ───── 形状检查（不碰 visited） ─────
    const childOf = (block: VmBlock, name: string): VmBlock | null => {
        const id = block.inputs[name]?.block;
        return id && blocks[id] ? blocks[id] : null;
    };
    /** 输入和字段正好是这些（顺序不论）；没有 mutation 的积木还要求没有 mutation */
    const exact = (block: VmBlock, inputs: string[], fields: string[] = [], dynamicNames: string[] = []): boolean => {
        const want = new Set([...inputs, ...dynamicNames]);
        const have = Object.keys(block.inputs);
        if (have.length !== want.size || !have.every(name => want.has(name))) return false;
        if (!have.every(name => !!childOf(block, name))) return false;
        const haveFields = Object.keys(block.fields);
        if (haveFields.length !== fields.length || !fields.every(name => !!block.fields[name])) return false;
        if (!dynamicNames.length && !MDT_VARIADIC[suffixOf(block) ?? ''] && api.meaningfulMutation(block)) return false;
        return !block.shadow;
    };
    interface Dynamic {count: number; names: string[]}
    /** 动态参数的积木：mutation 正好是槽数该有的样子，才算标准形状 */
    const dynamicOf = (block: VmBlock): Dynamic | null => {
        const base = schema[block.opcode];
        if (!base?.variadic) return null;
        const shape = dynamicShape(block.opcode, base, [], block);
        if (!shape || shape.error || !shape.declared || !mutationMatches(block, shape.mutation)) return null;
        const group = base.variadic[0];
        const names: string[] = [];
        for (let unit = 1; unit <= shape.counts[0]; unit++) for (const slot of group.slots) names.push(slotName(slot, unit));
        return {count: shape.counts[0], names};
    };
    const field = (block: VmBlock, name: string): string => String(block.fields[name]?.value ?? '');
    /** 文字输入框里的字面量（没被占用、没有别的字段 / 输入） */
    const textLiteral = (child: VmBlock | null): string | null => {
        if (!child || child.opcode !== 'text' || !child.shadow || visited.has(child.id)) return null;
        if (Object.keys(child.fields).join() !== 'TEXT' || Object.keys(child.inputs).length || api.meaningfulMutation(child)) return null;
        const raw = child.fields.TEXT.value;
        return typeof raw === 'string' ? raw : null;
    };
    const numberShadow = (child: VmBlock | null): string | null => {
        if (!child || child.opcode !== 'math_number' || !child.shadow || visited.has(child.id)) return null;
        if (Object.keys(child.fields).join() !== 'NUM' || Object.keys(child.inputs).length || api.meaningfulMutation(child)) return null;
        const raw = child.fields.NUM.value;
        return typeof raw === 'string' || typeof raw === 'number' ? String(raw) : null;
    };
    /** 解析器给数字字面量的编码：0 + n（数字运算的结果才是数字） */
    const numberEncoding = (child: VmBlock | null): string | null => {
        if (!child || child.opcode !== 'operator_add' || child.shadow || visited.has(child.id) || api.hasComment(child) ||
            api.meaningfulMutation(child) || Object.keys(child.fields).length) return null;
        if (Object.keys(child.inputs).sort().join() !== 'NUM1,NUM2') return null;
        const left = numberShadowOf(child, 'NUM1');
        const right = numberShadowOf(child, 'NUM2');
        return left === '0' && right !== null && isCanonicalNumber(right) ? right : null;
    };
    const numberShadowOf = (owner: VmBlock, name: string): string | null => {
        const input = owner.inputs[name];
        return input?.block && input.block === input.shadow ? numberShadow(blocks[input.block]) : null;
    };
    /** 解析器给 true / false 的编码：getObjFromJson("true") */
    const booleanEncoding = (child: VmBlock | null): boolean | null => {
        if (!child || suffixOf(child) !== 'getObjFromJson' || child.shadow || visited.has(child.id) || api.hasComment(child) ||
            !exact(child, ['VALUE'])) return null;
        const input = child.inputs.VALUE;
        const text = input.block === input.shadow ? textLiteral(blocks[input.block ?? '']) : null;
        return text === 'true' ? true : text === 'false' ? false : null;
    };
    /** getObjFromJson 的文字正好是这个字面量编出来的 JSON：顶层是非空对象 / 列表，JSON 往返不变，键里没有整数样的 / __proto__ */
    const canonicalJson = (child: VmBlock | null): unknown | undefined => {
        if (!child || suffixOf(child) !== 'getObjFromJson' || child.shadow || visited.has(child.id) || !exact(child, ['VALUE'])) return undefined;
        const input = child.inputs.VALUE;
        const text = input.block === input.shadow ? textLiteral(blocks[input.block ?? '']) : null;
        if (text === null) return undefined;
        try {
            const parsed: unknown = JSON.parse(text);
            if (typeof parsed !== 'object' || parsed === null || JSON.stringify(parsed) !== text) return undefined;
            if (Array.isArray(parsed) ? !parsed.length : !Object.keys(parsed).length) return undefined;
            return staticJson(parsed) ? parsed : undefined;
        } catch { return undefined; }
    };
    /** 这个 JSON 值里的对象键都能进静态字面量，嵌套不太深 */
    const staticJson = (item: unknown, depth = 0): boolean => {
        if (depth > 100) return false;
        // null 不进静态字面量（解析器对 {a: null} 报 E_MDT_NULL）：JSON 文字里带 null 的积木写成块式 JSON.parse("...")
        if (item === null) return false;
        if (Array.isArray(item)) return item.every(entry => staticJson(entry, depth + 1));
        if (item && typeof item === 'object') return Object.entries(item).every(([key, entry]) => isStaticKey(key) && staticJson(entry, depth + 1));
        return true;
    };
    const literalText = (item: unknown, depth = 0): string => {
        if (Array.isArray(item)) return `[${item.map(entry => literalText(entry, depth + 1)).join(', ')}]`;
        if (item && typeof item === 'object') {
            const entries = Object.entries(item);
            return `{ ${entries.map(([key, entry]) => `${isPropertyName(key) ? key : JSON.stringify(key)}: ${literalText(entry, depth + 1)}`).join(', ')} }`;
        }
        return item === null ? 'null' : JSON.stringify(item);
    };
    const emptyLiteral = (child: VmBlock | null): boolean => {
        const name = child ? suffixOf(child) : null;
        if (!child || (name !== 'getNewObject' && name !== 'getNewList') || child.shadow || visited.has(child.id)) return false;
        const info = dynamicOf(child);
        return !!info && info.count === 0 && exact(child, [], [], []);
    };
    /** 放在糖字面量里「编译器会当成静态值」的子项（决定外层能不能写成字面量） */
    const staticChild = (child: VmBlock | null): boolean => !!child && (textLiteral(child) !== null || numberEncoding(child) !== null ||
        booleanEncoding(child) !== null || canonicalJson(child) !== undefined || emptyLiteral(child));

    // ───── 打印零件 ─────
    const plain = (id: string | null, depth: number, expected = 'text', slot: Slot = {bare: true}): MdtPrinted => api.valueP(id, depth + 1, expected, slot);
    /** 进对象 / 列表的值：数字写成数字、布尔写成 true / false，文字框里的文字写成带引号的字符串 */
    const valueText = (id: string | null, depth: number): MdtPrinted => {
        const child = id ? blocks[id] : null;
        const number = numberEncoding(child);
        if (child && number !== null) {
            visited.add(child.id);
            for (const name of ['NUM1', 'NUM2']) visited.add(child.inputs[name].block as string);
            return {text: number, prec: number.startsWith('-') ? UNARY : PRIMARY};
        }
        const flagValue = booleanEncoding(child);
        if (child && flagValue !== null) {
            visited.add(child.id);
            visited.add(child.inputs.VALUE.block as string);
            return {text: String(flagValue), prec: PRIMARY};
        }
        return api.valueP(id, depth + 1, 'text', {});
    };
    const keyText = (id: string | null, depth: number): string => {
        const child = id ? blocks[id] : null;
        const literal = textLiteral(child);
        if (child && literal !== null) {
            visited.add(child.id);
            return isPropertyName(literal) ? `.${literal}` : isCanonicalNumber(literal) ? `[${literal}]` : `[${JSON.stringify(literal)}]`;
        }
        return `[${api.valueP(id, depth + 1, 'text', {}).text}]`;
    };
    /** 接收者必须是积木（输入框里的文字是临时数据名，糖里不写）；`foldable`：外面的写法会把没加括号的成员链折进路径 */
    const receiverOk = (block: VmBlock, name: string): boolean => {
        const child = childOf(block, name);
        // operator_join 会打印成模板字符串，后面的 [k] 会被读成取字符
        return !!child && !child.shadow && child.opcode !== 'operator_join';
    };
    const receiverText = (block: VmBlock, name: string, depth: number, folding: boolean): string => {
        const printed = api.valueP(block.inputs[name].block ?? null, depth + 1, 'text', {});
        const text = folding ? fold(printed) : wrapMember(printed);
        // 语句开头的 { 会被读成代码块：对象字面量当接收者要加括号（括号里的根不是成员链，折叠规则不变）
        return text.startsWith('{') ? `(${text})` : text;
    };
    const callName = (name: string): boolean => !api.blocked(name);
    const done = (block: VmBlock): void => { visited.add(block.id); };

    // ───── 表达式 ─────
    const expression = (block: VmBlock, depth: number): MdtPrinted | null => {
        const name = suffixOf(block);
        if (name === null || visited.has(block.id) || !has(name)) return null;
        switch (name) {
        case 'getPropOfObject': {
            const info = dynamicOf(block);
            if (!info || !exact(block, ['NAME_OR_OBJ', 'PROP'], [], info.names) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, true);
            const keys = ['PROP', ...info.names].map(key => keyText(block.inputs[key].block ?? null, depth)).join('');
            return {text: `${root}${keys}`, prec: MEMBER, chain: true};
        }
        case 'getNewObject':
        case 'getNewList': {
            const info = dynamicOf(block);
            if (!info || !exact(block, [], [], info.names)) return null;
            const object = name === 'getNewObject';
            if (!info.count) { done(block); return {text: object ? '{}' : '[]', prec: PRIMARY}; }
            const children = info.names.map(item => childOf(block, item));
            const keyNames = object ? info.names.filter((_, index) => index % 2 === 0) : [];
            const keys = keyNames.map(item => textLiteral(childOf(block, item)));
            const values = children.filter((_, index) => !object || index % 2 === 1);
            // 键值全是静态字面量：解析器会把它编成 getObjFromJson，这块是 getNewObject / getNewList，只能写块式
            const staticKeys = !object || (keys.every(item => item !== null && isStaticKey(item)) && new Set(keys).size === keys.length);
            if (staticKeys && values.every(child => staticChild(child))) return null;
            done(block);
            if (!object) return {text: `[${values.map((_, index) => valueText(block.inputs[info.names[index]].block ?? null, depth).text).join(', ')}]`, prec: PRIMARY};
            const entries = keyNames.map((keyName, index) => {
                const keyChild = childOf(block, keyName);
                const literal = textLiteral(keyChild);
                let key: string;
                if (keyChild && literal !== null) {
                    visited.add(keyChild.id);
                    key = isPropertyName(literal) ? literal : JSON.stringify(literal);
                } else key = `[${api.valueP(block.inputs[keyName].block ?? null, depth + 1, 'text', {}).text}]`;
                return `${key}: ${valueText(block.inputs[info.names[index * 2 + 1]].block ?? null, depth).text}`;
            });
            return {text: `{ ${entries.join(', ')} }`, prec: PRIMARY};
        }
        case 'createListWithLength': {
            const info = dynamicOf(block);
            if (!info || !exact(block, ['N', 'VALUE'], [], info.names) || !callName('list')) return null;
            done(block);
            const first = api.valueP(block.inputs.N.block ?? null, depth + 1, 'math_number', {bare: true}).text;
            const extra = info.names.map(item => api.valueP(block.inputs[item].block ?? null, depth + 1, 'math_number', {bare: true}).text);
            const fill = valueText(block.inputs.VALUE.block ?? null, depth).text;
            return {text: `list(${extra.length ? `[${[first, ...extra].join(', ')}]` : first}, ${fill})`, prec: PRIMARY};
        }
        case 'getObjFromJson': {
            if (!exact(block, ['VALUE'])) return null;
            const parsed = canonicalJson(block);
            if (parsed !== undefined) {
                done(block);
                visited.add(block.inputs.VALUE.block as string);
                return {text: literalText(parsed), prec: PRIMARY};
            }
            done(block);
            return {text: `JSON.parse(${plain(block.inputs.VALUE.block ?? null, depth, 'text', {}).text})`, prec: PRIMARY};
        }
        case 'JSONOf': {
            if (!exact(block, ['VALUE'])) return null;
            done(block);
            return {text: `JSON.stringify(${valueText(block.inputs.VALUE.block ?? null, depth).text})`, prec: PRIMARY};
        }
        case 'copyFrom': {
            if (!exact(block, ['OBJ'], ['OP']) || !['shallow', 'deep'].includes(field(block, 'OP'))) return null;
            done(block);
            // OBJ 没有默认输入框：字面量按「数字 → 数字框、文字 → 文字框」读回
            return {text: `${field(block, 'OP') === 'deep' ? 'structuredClone' : 'clone'}(${api.valueP(block.inputs.OBJ.block ?? null, depth + 1, undefined, {bare: true}).text})`, prec: PRIMARY};
        }
        case 'typeOf': {
            if (!exact(block, ['VALUE'])) return null;
            done(block);
            const printed = valueText(block.inputs.VALUE.block ?? null, depth);
            return {text: `typeof ${printed.prec >= UNARY ? printed.text : `(${printed.text})`}`, prec: UNARY};
        }
        case 'checkType': {
            const callee = TYPE_BY_OP[field(block, 'TYPE')];
            if (!exact(block, ['VALUE'], ['TYPE']) || !callee || (callee !== 'Array.isArray' && !callName(callee))) return null;
            done(block);
            return {text: `${callee}(${valueText(block.inputs.VALUE.block ?? null, depth).text})`, prec: PRIMARY};
        }
        case 'strictlyEqual': {
            if (!exact(block, ['A', 'B']) || !callName('same')) return null;
            done(block);
            return {text: `same(${valueText(block.inputs.A.block ?? null, depth).text}, ${valueText(block.inputs.B.block ?? null, depth).text})`, prec: PRIMARY};
        }
        case 'sizeOfObject': {
            if (!exact(block, ['NAME_OR_OBJ']) || !receiverOk(block, 'NAME_OR_OBJ') || !callName('size')) return null;
            done(block);
            return {text: `size(${plain(block.inputs.NAME_OR_OBJ.block ?? null, depth, 'text').text})`, prec: PRIMARY};
        }
        case 'ifObjectPropExist': {
            if (!exact(block, ['NAME_OR_OBJ', 'PROP']) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, false);
            return {text: `${root}.has(${plain(block.inputs.PROP.block ?? null, depth, 'text').text})`, prec: MEMBER};
        }
        case 'getAllProperties': {
            const kind = field(block, 'OPTION');
            if (!exact(block, ['NAME_OR_OBJ'], ['OPTION']) || !(kind in OBJECT_STATICS) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            return {text: `Object.${kind}(${plain(block.inputs.NAME_OR_OBJ.block ?? null, depth, 'text').text})`, prec: PRIMARY};
        }
        case 'getPropOfObjectByIdx': {
            const kind = field(block, 'OPTION');
            if (!exact(block, ['NAME_OR_OBJ', 'IDX'], ['OPTION']) || !['name', 'value'].includes(kind) || !receiverOk(block, 'NAME_OR_OBJ') ||
                !callName(kind === 'name' ? 'keyAt' : 'valueAt')) return null;
            done(block);
            return {text: `${kind === 'name' ? 'keyAt' : 'valueAt'}(${plain(block.inputs.NAME_OR_OBJ.block ?? null, depth, 'text').text}, ` +
                `${api.valueP(block.inputs.IDX.block ?? null, depth + 1, 'math_number', {bare: true}).text})`, prec: PRIMARY};
        }
        case 'getSubObject': {
            const kind = field(block, 'TYPE');
            if (!exact(block, ['OBJ', 'KEYS'], ['TYPE']) || !['obj', 'v'].includes(kind) || !callName(kind === 'obj' ? 'pick' : 'pickValues')) return null;
            done(block);
            return {text: `${kind === 'obj' ? 'pick' : 'pickValues'}(${plain(block.inputs.OBJ.block ?? null, depth, 'text').text}, ` +
                `${plain(block.inputs.KEYS.block ?? null, depth, 'text').text})`, prec: PRIMARY};
        }
        case 'indexOf': {
            if (!exact(block, ['NAME_OR_OBJ', 'VALUE', 'N']) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, false);
            const count = numberShadowOf(block, 'N');
            const item = plain(block.inputs.VALUE.block ?? null, depth, 'text').text;
            if (count === '1' || count === '-1') {
                visited.add(block.inputs.N.block as string);
                return {text: `${root}.${count === '1' ? 'indexOf' : 'lastIndexOf'}(${item})`, prec: MEMBER};
            }
            const nth = api.valueP(block.inputs.N.block ?? null, depth + 1, 'math_number', {bare: true}).text;
            return {text: `${root}.nthIndexOf(${item}, ${nth})`, prec: MEMBER};
        }
        case 'pop': {
            if (!exact(block, ['LIST', 'IDX']) || !receiverOk(block, 'LIST')) return null;
            done(block);
            const root = receiverText(block, 'LIST', depth, false);
            if (numberShadowOf(block, 'IDX') === '-1') {
                visited.add(block.inputs.IDX.block as string);
                return {text: `${root}.pop()`, prec: MEMBER};
            }
            return {text: `${root}.pop(${api.valueP(block.inputs.IDX.block ?? null, depth + 1, 'math_number', {bare: true}).text})`, prec: MEMBER};
        }
        case 'slice': {
            if (!exact(block, ['NAME_OR_OBJ', 'A', 'B']) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, false);
            return {text: `${root}.range(${plain(block.inputs.A.block ?? null, depth, 'text').text}, ${plain(block.inputs.B.block ?? null, depth, 'text').text})`, prec: MEMBER};
        }
        case 'join': {
            if (!exact(block, ['CH', 'NAME_OR_OBJ']) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, false);
            return {text: `${root}.join(${plain(block.inputs.CH.block ?? null, depth, 'text').text})`, prec: MEMBER};
        }
        case 'split': {
            if (!exact(block, ['CH', 'STR'])) return null;
            done(block);
            // 文字框里的字符串可以直接当接收者：`"a,b".split(",")`；写成带引号的，数字样的也不例外
            const root = wrapMember(api.valueP(block.inputs.STR.block ?? null, depth + 1, 'text', {}));
            return {text: `${root}.split(${plain(block.inputs.CH.block ?? null, depth, 'text').text})`, prec: MEMBER};
        }
        case 'mergeList': {
            const method = MERGE_BY_OP[field(block, 'OP')];
            if (!exact(block, ['LIST1', 'LIST2'], ['OP']) || !method || !receiverOk(block, 'LIST1')) return null;
            done(block);
            const root = receiverText(block, 'LIST1', depth, false);
            return {text: `${root}.${method}(${plain(block.inputs.LIST2.block ?? null, depth, 'text').text})`, prec: MEMBER};
        }
        case 'equivalent': {
            if (!exact(block, ['A', 'B']) || !callName('equivalent')) return null;
            done(block);
            return {text: `equivalent(${valueText(block.inputs.A.block ?? null, depth).text}, ${valueText(block.inputs.B.block ?? null, depth).text})`, prec: PRIMARY};
        }
        case 'flat': {
            if (!exact(block, ['NAME_OR_OBJ', 'DEPTH']) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, false);
            return {text: `${root}.flat(${api.valueP(block.inputs.DEPTH.block ?? null, depth + 1, 'math_number', {bare: true}).text})`, prec: MEMBER};
        }
        case 'findByProp': {
            const menu = field(block, 'MENU');
            if (!exact(block, ['NAME_OR_OBJ', 'KEY', 'VALUE'], ['MENU']) || (menu !== 'value' && menu !== 'idx') || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, false);
            const key = plain(block.inputs.KEY.block ?? null, depth, 'text').text;
            return {text: `${root}.${menu === 'value' ? 'findByProp' : 'findIndexByProp'}(${key}, ${valueText(block.inputs.VALUE.block ?? null, depth).text})`, prec: MEMBER};
        }
        case 'splitToObj': {
            if (!exact(block, ['STR', 'CH1', 'CH2'])) return null;
            done(block);
            const root = wrapMember(api.valueP(block.inputs.STR.block ?? null, depth + 1, 'text', {}));
            return {text: `${root}.splitToObj(${plain(block.inputs.CH1.block ?? null, depth, 'text').text}, ${plain(block.inputs.CH2.block ?? null, depth, 'text').text})`, prec: MEMBER};
        }
        case 'joinObj': {
            if (!exact(block, ['OBJ', 'CH1', 'CH2']) || !receiverOk(block, 'OBJ')) return null;
            done(block);
            const root = receiverText(block, 'OBJ', depth, false);
            return {text: `${root}.joinObj(${plain(block.inputs.CH1.block ?? null, depth, 'text').text}, ${plain(block.inputs.CH2.block ?? null, depth, 'text').text})`, prec: MEMBER};
        }
        case 'getPropByPath': {
            if (!exact(block, ['OBJ', 'PATH']) || !callName('getPath')) return null;
            done(block);
            return {text: `getPath(${plain(block.inputs.OBJ.block ?? null, depth, 'text').text}, ${plain(block.inputs.PATH.block ?? null, depth, 'text').text})`, prec: PRIMARY};
        }
        case 'getByJsonPath': {
            const kind = field(block, 'TYPE');
            if (!exact(block, ['OBJ', 'PATH'], ['TYPE']) || !callName('jsonPath')) return null;
            done(block);
            const head = `${plain(block.inputs.OBJ.block ?? null, depth, 'text').text}, ${plain(block.inputs.PATH.block ?? null, depth, 'text').text}`;
            return {text: `jsonPath(${head}${kind === JSON_PATH_DEFAULT ? '' : `, ${JSON.stringify(kind)}`})`, prec: PRIMARY};
        }
        case 'merge': {
            const info = dynamicOf(block);
            if (!info || !exact(block, ['A', 'B'], [], info.names) || !callName('merge')) return null;
            done(block);
            const parts = ['A', 'B', ...info.names].map(key => plain(block.inputs[key].block ?? null, depth, 'text').text);
            return {text: `merge(${parts.join(', ')})`, prec: PRIMARY};
        }
        case 'getNewSet': {
            const info = dynamicOf(block);
            if (!info || !exact(block, [], [], info.names)) return null;
            done(block);
            if (!info.count) return {text: 'new Set()', prec: PRIMARY};
            return {text: `new Set([${info.names.map(item => valueText(block.inputs[item].block ?? null, depth).text).join(', ')}])`, prec: PRIMARY};
        }
        case 'toSet': {
            if (!exact(block, ['VALUE'])) return null;
            done(block);
            const source = plain(block.inputs.VALUE.block ?? null, depth, 'text').text;
            // new Set([...]) 是集合字面量（getNewSet）；列表字面量当来源要多套一层括号
            return {text: `new Set(${source.startsWith('[') ? `(${source})` : source})`, prec: PRIMARY};
        }
        case 'mergeSet': {
            const method = SET_BY_OP[field(block, 'OP')];
            if (!exact(block, ['LIST1', 'LIST2'], ['OP']) || !method) return null;
            done(block);
            return {text: `Set.${method}(${plain(block.inputs.LIST1.block ?? null, depth, 'text').text}, ${plain(block.inputs.LIST2.block ?? null, depth, 'text').text})`, prec: PRIMARY};
        }
        case 'mapList':
        case 'reduceList':
        case 'someAll':
        case 'findInList':
        case 'listFrom': {
            const kind = field(block, 'TYPE');
            const menu = field(block, 'MENU');
            let method: string | undefined;
            let fixed: string[] = [];
            if (name === 'mapList') { method = 'map'; fixed = ['NAME_OR_OBJ', 'ITEM', 'IDX', 'EXP']; }
            else if (name === 'reduceList') { method = 'reduce'; fixed = ['NAME_OR_OBJ', 'ACC0', 'ACC', 'ITEM', 'IDX', 'EXP']; }
            else if (name === 'someAll') { method = SOME_BY_TYPE[kind]; fixed = ['TYPE', 'NAME_OR_OBJ', 'CONDITION', 'ITEM', 'IDX']; }
            else if (name === 'findInList') {
                method = FIND_BY_SHAPE[`${menu}/${kind}`];
                fixed = ['MENU', 'TYPE', 'NAME_OR_OBJ', 'CONDITION', 'ITEM', 'IDX'];
            } else { method = 'list'; fixed = ['N', 'IDX', 'ITEM']; }
            const fieldNames: string[] = fixed.filter(item => item === 'TYPE' || item === 'MENU');
            const inputNames = fixed.filter(item => !fieldNames.includes(item));
            if (!method || !exact(block, inputNames, fieldNames) || (name !== 'listFrom' && !receiverOk(block, 'NAME_OR_OBJ')) ||
                (name === 'listFrom' && !callName('list'))) return null;
            const plan = api.callbackPlan(block);
            if (!plan) return null;
            done(block);
            const body = (id: string | null, d: number): string => valueText(id, d - 1).text;
            if (name === 'listFrom') {
                const length = api.valueP(block.inputs.N.block ?? null, depth + 1, 'math_number', {bare: true}).text;
                const parts = api.printCallback(plan, depth, {expression: body});
                return {text: `list(${length}, (${parts.aliases.join(', ')}) => ${parts.body})`, prec: PRIMARY};
            }
            const root = receiverText(block, 'NAME_OR_OBJ', depth, false);
            // map / reduce 的回调体产出的值放进列表（数字、布尔按值写）；条件体是布尔表达式
            const bodyOptions = name === 'mapList' || name === 'reduceList' ? {expression: body} : {};
            const initial = name === 'reduceList' ? valueText(block.inputs.ACC0.block ?? null, depth).text : null;
            const parts = api.printCallback(plan, depth, bodyOptions);
            const arrow = `(${parts.aliases.join(', ')}) => ${parts.body}`;
            return {text: `${root}.${method}(${arrow}${initial !== null ? `, ${initial}` : ''})`, prec: MEMBER};
        }
        case 'getTempData':
        case 'ifTempDataExist': {
            if (!exact(block, ['NAME']) || !callName('store')) return null;
            done(block);
            return {text: `store.${name === 'getTempData' ? 'get' : 'has'}(${plain(block.inputs.NAME.block ?? null, depth, 'text').text})`, prec: PRIMARY};
        }
        case 'listAllData': {
            if (!exact(block, []) || !callName('store')) return null;
            done(block);
            return {text: 'store.names()', prec: PRIMARY};
        }
        default: return null;
        }
    };

    // ───── 语句 ─────
    const statement = (block: VmBlock, depth: number): string | null => {
        const name = suffixOf(block);
        if (name === null || visited.has(block.id) || !has(name)) return null;
        switch (name) {
        case 'setPropOfObject': {
            const info = dynamicOf(block);
            const op = field(block, 'OP');
            if (!info || !exact(block, ['NAME_OR_OBJ', 'PROP', 'VALUE'], ['OP'], info.names) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            if (op !== 'set' && op !== 'add') return null;
            // += 接字符串字面量读回来是报错：写不成糖
            if (op === 'add') {
                const child = childOf(block, 'VALUE');
                const literal = textLiteral(child);
                if (literal !== null && !isCanonicalNumber(literal)) return null;
                if (child && child.opcode === 'operator_join') return null;
            }
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, true);
            const keys = ['PROP', ...info.names].map(key => keyText(block.inputs[key].block ?? null, depth)).join('');
            const target = `${root}${keys}`;
            if (op === 'set') return `${target} = ${valueText(block.inputs.VALUE.block ?? null, depth).text};`;
            const printed = plain(block.inputs.VALUE.block ?? null, depth, 'text');
            if (printed.negated !== undefined) return `${target} -= ${printed.negated};`;
            if (/^-\d/.test(printed.text) && isCanonicalNumber(printed.text)) return `${target} -= ${printed.text.slice(1)};`;
            return `${target} += ${printed.text};`;
        }
        case 'addItemToList2': {
            const info = dynamicOf(block);
            const method = PUSH_BY_OP[field(block, 'OP')];
            if (!info || !method || !exact(block, ['NAME_OR_OBJ', 'VALUE'], ['OP'], info.names) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, true);
            const path = info.names.map(key => keyText(block.inputs[key].block ?? null, depth)).join('');
            return `${root}${path}.${method}(${valueText(block.inputs.VALUE.block ?? null, depth).text});`;
        }
        case 'delPropOfObject': {
            if (!exact(block, ['NAME_OR_OBJ', 'PROP']) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, false);
            return `delete ${root}${keyText(block.inputs.PROP.block ?? null, depth)};`;
        }
        case 'insertItemIntoList': {
            if (!exact(block, ['NAME_OR_OBJ', 'IDX', 'VALUE']) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, false);
            return `${root}.insert(${api.valueP(block.inputs.IDX.block ?? null, depth + 1, 'math_number', {bare: true}).text}, ` +
                `${valueText(block.inputs.VALUE.block ?? null, depth).text});`;
        }
        case 'opList': {
            const method = LIST_OP_BY_OP[field(block, 'OP')];
            if (!exact(block, ['NAME_OR_OBJ'], ['OP']) || !method || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            return `${receiverText(block, 'NAME_OR_OBJ', depth, false)}.${method}();`;
        }
        case 'sortListByProp': {
            const method = SORT_BY_OP[field(block, 'OP')];
            if (!exact(block, ['NAME_OR_OBJ', 'PROP'], ['OP']) || !method || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, false);
            return `${root}.${method}(${plain(block.inputs.PROP.block ?? null, depth, 'text').text});`;
        }
        case 'clear': {
            if (!exact(block, ['NAME']) || !receiverOk(block, 'NAME')) return null;
            done(block);
            return `${receiverText(block, 'NAME', depth, false)}.clear();`;
        }
        case 'mergeObject': {
            if (!exact(block, ['NAME_OR_OBJ', 'OBJ']) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const target = plain(block.inputs.NAME_OR_OBJ.block ?? null, depth, 'text').text;
            return `Object.assign(${target}, ${plain(block.inputs.OBJ.block ?? null, depth, 'text').text});`;
        }
        case 'addToSet':
        case 'removeFromSet': {
            if (!exact(block, ['NAME_OR_OBJ', 'VALUE']) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, false);
            return `${root}.${name === 'addToSet' ? 'add' : 'delete'}(${valueText(block.inputs.VALUE.block ?? null, depth).text});`;
        }
        case 'sortListByRule': {
            if (!exact(block, ['NAME_OR_OBJ', 'A', 'B', 'EXP']) || !receiverOk(block, 'NAME_OR_OBJ')) return null;
            const plan = api.callbackPlan(block);
            if (!plan) return null;
            done(block);
            const root = receiverText(block, 'NAME_OR_OBJ', depth, false);
            const parts = api.printCallback(plan, depth);
            return `${root}.sort((${parts.aliases.join(', ')}) => ${parts.body});`;
        }
        case 'forEachWithObj': {
            // 循环体可以是空的（SUBSTACK 在、里面没积木），所以不用 exact
            const names = Object.keys(block.inputs).sort().join();
            if (names !== 'KEY,NAME_OR_OBJ,SUBSTACK,VALUE' || block.shadow || !childOf(block, 'NAME_OR_OBJ') || Object.keys(block.fields).length ||
                api.meaningfulMutation(block)) return null;
            const plan = api.callbackPlan(block);
            if (!plan) return null;
            done(block);
            const iterable = plain(block.inputs.NAME_OR_OBJ.block ?? null, depth, 'text').text;
            const parts = api.printCallback(plan, depth, {loop: true});
            const [key, item] = parts.aliases;
            return parts.used.has(key) ? `for (const [${key}, ${item}] of Object.entries(${iterable})) ${parts.body}` :
                `for (const ${item} of ${iterable}) ${parts.body}`;
        }
        case 'setTempData': {
            const op = field(block, 'OP');
            if (!exact(block, ['NAME', 'VALUE'], ['OP']) || (op !== 'set' && op !== 'add') || !callName('store')) return null;
            if (op === 'add') {
                const literal = textLiteral(childOf(block, 'VALUE'));
                if (literal !== null && !isCanonicalNumber(literal)) return null;
            }
            done(block);
            const key = plain(block.inputs.NAME.block ?? null, depth, 'text').text;
            const item = op === 'set' ? valueText(block.inputs.VALUE.block ?? null, depth) : plain(block.inputs.VALUE.block ?? null, depth, 'text');
            return `store.${op}(${key}, ${item.text});`;
        }
        case 'delTempData': {
            if (!exact(block, ['NAME']) || !callName('store')) return null;
            done(block);
            return `store.delete(${plain(block.inputs.NAME.block ?? null, depth, 'text').text});`;
        }
        case 'deleteAllTempData': {
            if (!exact(block, []) || !callName('store')) return null;
            done(block);
            return 'store.clear();';
        }
        default: {
            const config = CONFIG_BY_SUFFIX[name];
            if (!config || !exact(block, [config.input]) || !callName('ads')) return null;
            const menu = childOf(block, config.input);
            const input = block.inputs[config.input];
            if (!menu || input.block !== input.shadow || !menu.shadow || visited.has(menu.id) || menu.opcode !== `${prefix}_menu_${config.kind === 'bool' ? 'ON_OFF' : '1OR0'}` ||
                Object.keys(menu.inputs).length || Object.keys(menu.fields).length !== 1) return null;
            const raw = String(Object.values(menu.fields)[0].value);
            const text = config.kind === 'bool' ? (raw === 'on' ? 'true' : raw === 'off' ? 'false' : null) : (raw === '1' || raw === '0' ? raw : null);
            if (text === null) return null;
            done(block);
            visited.add(menu.id);
            return `ads.${config.name}(${text});`;
        }
        }
    };
    const has = (name: string): boolean => `${prefix}_${name}` in schema;

    /** 解析器眼里的「对象」：变量、形参、成员链、糖产出对象 / 列表的积木 */
    const objectLike = (id: string | null | undefined): boolean => {
        const child = id ? blocks[id] : undefined;
        if (!child || child.shadow) return false;
        if (child.opcode === 'data_variable' || child.opcode === 'argument_reporter_string_number' ||
            child.opcode === 'argument_reporter_boolean' || child.opcode === 'ccw_hat_parameter') return true;
        return suffixOf(child) !== null;
    };

    return {prefix, expression, statement, objectLike, isMdtBlock: id => isMdt(id)};
};

