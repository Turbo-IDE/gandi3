// 摸底：语料里积木表都长什么样（字段、输入、影子、mutation、注释……），DSL 要能一字不差地复现这些。
const {loadTargets, corpusFiles} = require('./corpus.cjs');

(async () => {
    const files = corpusFiles();
    const stat = {
        files: 0, failed: [], targets: 0, blocks: 0,
        keys: new Map(), inputShapes: new Map(), fieldShapes: new Map(), mutationTags: new Map(),
        opcodes: new Set(), shadowOps: new Set(), obscured: 0, emptyInputs: 0, inputKeyMismatch: 0,
        numberTypes: new Map(), xyTypes: new Map(), commentKeys: new Map(), weird: []
    };
    const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
    for (const f of files) {
        const r = await loadTargets(f);
        if (!r || r.error) {
            stat.failed.push(`${require('path').basename(f)}: ${r && r.error}`);
            continue;
        }
        stat.files++;
        for (const t of r.targets) {
            stat.targets++;
            for (const [id, b] of Object.entries(t.blocks)) {
                stat.blocks++;
                bump(stat.keys, Object.keys(b).sort().join(','));
                stat.opcodes.add(b.opcode);
                if (b.shadow) stat.shadowOps.add(b.opcode);
                if (b.id !== id) stat.weird.push(`id mismatch ${id} vs ${b.id}`);
                for (const [k, inp] of Object.entries(b.inputs || {})) {
                    if (inp.name !== k) stat.inputKeyMismatch++;
                    bump(stat.inputShapes, Object.keys(inp).sort().join(','));
                    if (inp.block && inp.shadow && inp.block !== inp.shadow) stat.obscured++;
                    if (!inp.block && !inp.shadow) stat.emptyInputs++;
                }
                for (const [k, fl] of Object.entries(b.fields || {})) {
                    bump(stat.fieldShapes, Object.keys(fl).sort().join(','));
                    bump(stat.numberTypes, `${typeof fl.value}`);
                    if (fl.name !== k) stat.weird.push(`field key mismatch ${b.opcode}.${k}`);
                }
                if (b.mutation) bump(stat.mutationTags, `${b.opcode}:${Object.keys(b.mutation).sort().join(',')}`);
                if (b.topLevel) bump(stat.xyTypes, `${typeof b.x}/${typeof b.y}`);
            }
            for (const c of Object.values(t.comments)) bump(stat.commentKeys, Object.keys(c).sort().join(','));
        }
    }
    const top = (m, n = 40) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
    require('fs').writeFileSync(process.env.SURVEY_OUT, JSON.stringify({
        files: stat.files, failed: stat.failed.length, failedSample: stat.failed.slice(0, 8), targets: stat.targets, blocks: stat.blocks,
        opcodeCount: stat.opcodes.size, shadowOps: [...stat.shadowOps].sort(),
        blockKeySets: top(stat.keys), inputShapes: top(stat.inputShapes), fieldShapes: top(stat.fieldShapes),
        fieldValueTypes: top(stat.numberTypes), xyTypes: top(stat.xyTypes), obscured: stat.obscured, emptyInputs: stat.emptyInputs,
        inputKeyMismatch: stat.inputKeyMismatch, mutationShapes: top(stat.mutationTags, 30), commentKeys: top(stat.commentKeys),
        weird: stat.weird.slice(0, 10)
    }, null, 1));
})();
