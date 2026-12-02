import {loadBlockly} from '@/blocks/loadBlockly';
import {runtimeSchema} from './runtimeSchema';
import type {Schema} from './compiler';
import coreSchema from './core-schema.json';

export const downloadBlockSchema = async (): Promise<number> => {
    await loadBlockly();
    const schema = runtimeSchema();
    for (const [opcode, spec] of Object.entries(coreSchema as Schema)) {
        if (schema[opcode] && spec.text) schema[opcode].text = spec.text;
    }
    const url = URL.createObjectURL(new Blob([`${JSON.stringify(schema, null, 2)}\n`], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'schema.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    return Object.keys(schema).length;
};
