const printBlocks = blocks => Object.entries(blocks).map(([id, value]) =>
    `block(${JSON.stringify({id, value})});`).join('\n') + (Object.keys(blocks).length ? '\n' : '');

const parseBlocks = source => {
    const blocks = {};
    for (const [index, line] of source.split('\n').entries()) {
        if (!line.trim()) continue;
        const match = /^block\((\{.*\})\);$/.exec(line);
        if (!match) return {blocks: null, diagnostics: [{code: 'E_JS_EXPR', line: index + 1, column: 1}]};
        let entry;
        try { entry = JSON.parse(match[1]); }
        catch (error) { return {blocks: null, diagnostics: [{code: 'E_JSON', line: index + 1, column: 7, message: error.message}]}; }
        if (!entry || typeof entry.id !== 'string' || !entry.id ||
            !entry.value || typeof entry.value !== 'object' || Array.isArray(entry.value) ||
            entry.value.id !== entry.id || Object.hasOwn(blocks, entry.id)) {
            return {blocks: null, diagnostics: [{code: 'E_BLOCK', line: index + 1, column: 7}]};
        }
        blocks[entry.id] = entry.value;
    }
    return {blocks, diagnostics: []};
};

module.exports = {printBlocks, parseBlocks};
