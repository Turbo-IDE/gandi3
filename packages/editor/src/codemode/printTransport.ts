import type {CheckSource} from '../dsl/selfcheck';
import type {PageSource} from '../dsl/segmentPrint';
import type {PrintOptions} from '../dsl/printer';
import type {BlockTable} from '../dsl/blocks';

export interface PrintTransport {source: PageSource; options: PrintOptions}

// This is a private worker wire format, NOT a source snapshot or a compiler
// context. The caller retains the complete CheckSource for its exact before/after
// acquisition proof and all subsequent checks. No result is cached across calls.
const dataRecord = (value: object): PropertyDescriptorMap | null => {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const descriptors = Object.getOwnPropertyDescriptors(value);
    for (const key of Reflect.ownKeys(descriptors)) {
        const descriptor = Reflect.get(descriptors, key) as PropertyDescriptor;
        // Object spread would evaluate enumerable symbol getters, unlike native
        // structured clone. Fall back before touching such accessor metadata.
        if (descriptor.enumerable && !('value' in descriptor)) return null;
    }
    return descriptors;
};
const scalar = (value: unknown): boolean => value === null ||
    (typeof value !== 'object' && typeof value !== 'function' && typeof value !== 'symbol');

/** Preserve prototype enumeration/last-write wins and the printer's own fallback.
 * Accessor/non-plain records use the original clone path instead of reading them
 * early. Local prototypes stay in source.blocks and retain final precedence.
 */
export const preparePrintTransport = (source: CheckSource, options: PrintOptions): PrintTransport => {
    const original = {source, options};
    const sourceData = dataRecord(source), optionData = dataRecord(options);
    if (!sourceData || !optionData) return original;
    for (const key of ['blocks', 'comments', 'frames', 'schema', 'context']) {
        if (sourceData[key] && !sourceData[key].enumerable) return original;
    }
    if (optionData.procedures && !optionData.procedures.enumerable) return original;
    const blocks = sourceData.blocks?.value;
    const external = optionData.procedures?.value as BlockTable | undefined;
    let procedures: BlockTable | undefined;
    if (external && external !== blocks) {
        const externalPrototype = Object.getPrototypeOf(external);
        if (externalPrototype !== Object.prototype && externalPrototype !== null) return original;
        procedures = Object.create(null) as BlockTable;
        for (const id of Object.keys(external)) {
            const entry = Object.getOwnPropertyDescriptor(external, id);
            if (!entry || !('value' in entry)) return original;
            const block = entry.value;
            // Same-ID local aliases are read again by the printer, last. Omitting
            // their earlier external occurrence cannot change the winning type.
            const local = Object.getOwnPropertyDescriptor(blocks, id);
            if (local?.enumerable && 'value' in local && local.value === block) continue;
            if (!block || typeof block !== 'object') return original;
            const record = dataRecord(block);
            if (!record) return original;
            const opcode = record.opcode;
            // The clone discards non-enumerable opcodes; do not classify them as prototypes.
            if (!opcode?.enumerable || opcode.value !== 'procedures_prototype') continue;
            const mutation = record.mutation?.enumerable ? record.mutation.value : undefined;
            if (!mutation) continue;
            if (typeof mutation !== 'object') return original;
            const metadata = dataRecord(mutation);
            if (!metadata) return original;
            const proccode = metadata.proccode?.enumerable ? metadata.proccode.value : undefined;
            const returntype = metadata.returntype?.enumerable ? metadata.returntype.value : undefined;
            const isreporter = metadata.isreporter?.enumerable ? metadata.isreporter.value : undefined;
            if (![proccode, returntype, isreporter].every(scalar)) return original;
            if (!proccode) continue;
            procedures[id] = {id, opcode: 'procedures_prototype', shadow: true, inputs: {}, fields: {},
                mutation: {proccode, returntype, isreporter}};
        }
    }
    return {source: {blocks, comments: sourceData.comments?.value, frames: sourceData.frames?.value,
        schema: sourceData.schema?.value, context: sourceData.context?.value},
    options: {...options, procedures: external === blocks ? blocks : procedures}};
};
