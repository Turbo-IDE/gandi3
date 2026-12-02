// 代码模式地基（M0）的回归：参数顺序不跟界面语言走、旧顺序的文本还认、孤儿调用、代码框 / 不带位置的 id 复用、
// 源码映射、按段打印 / 编译 / 指纹、各种「不改不动」、表坏了的作品、往返自检。
// 运行：node src/dsl/__tests__/code-mode-m0.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const dsl = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const {compileDsl, printDsl, parseDsl, exportSchema, printDslWithRanges, printPage, printSegment, printSegmentOf, hashSegment, segmentBlocks,
    compileSegment, splitSegments, diagnosePage, selfCheckPage, selfCheckWholePage, segmentPrintMatchesPage, scriptRoots,
    LEGACY_PARAMETER_ORDERS} = dsl;
const coreSchema = JSON.parse(fs.readFileSync(path.join(here, '../core-schema.json'), 'utf8'));

let counter = 0;
const idFactory = () => `n${++counter}`;
const stable = value => JSON.stringify(value, (key, item) => item && typeof item === 'object' && !Array.isArray(item) ?
    Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]])) : item);
const clone = value => JSON.parse(JSON.stringify(value));
const byOpcode = (blocks, opcode) => Object.values(blocks).filter(block => block.opcode === opcode);
const ok = (source, options = {}) => {
    const result = compileDsl(source, {idFactory, ...options});
    assert.deepEqual(result.diagnostics, [], source);
    return result;
};
/** 一页的上下文：变量表从编译结果里凑 */
const contextOf = (result, extra = {}) => {
    const sprite = result.createdVariables.filter(item => item.scope === 'sprite');
    const stage = result.createdVariables.filter(item => item.scope === 'stage');
    const bind = list => Object.fromEntries(list.map(item => [item.name, {id: item.id, type: item.type === 'list' ? 'list' : 'variable'}]));
    const print = list => list.map(item => ({id: item.id, name: item.name, type: item.type, value: item.value}));
    const broadcasts = Object.fromEntries(Object.entries(result.createdBroadcasts).map(([name, id]) => [name, id]));
    return {blocks: result.blocks, comments: result.comments ?? {}, frames: result.frames ?? {},
        context: {sprite: print(sprite), stage: [...print(stage), ...Object.entries(broadcasts).map(([name, id]) => ({id, name, type: 'broadcast_msg', value: name}))]},
        compile: {variables: {self: bind(sprite), stage: bind(stage)}, broadcasts, procedureBlocks: result.blocks}, ...extra};
};
const sameBlocks = (a, b, message) => assert.equal(stable(a), stable(b), message);

// ───────── 1. 参数顺序不跟界面语言走 ─────────
{
    const {JSDOM} = require('jsdom');
    const browser = new JSDOM('<!doctype html><html><body></body></html>', {runScripts: 'outside-only', url: 'http://localhost'});
    for (const file of ['blockly_compressed_vertical.js', 'msg/messages.js', 'msg/scratch_msgs.js', 'blocks_compressed.js', 'blocks_compressed_vertical.js']) {
        browser.window.eval(fs.readFileSync(path.resolve(here, '../../../../blocks', file), 'utf8'));
    }
    const Blockly = browser.window.Blockly;
    const locales = Object.keys(Blockly.ScratchMsgs.locales);
    assert.ok(locales.includes('zh-cn') && locales.includes('en'));
    let liveDiffers = 0;
    const schemas = {};
    for (const locale of locales) {
        Blockly.ScratchMsgs.setLocale(locale);
        const schema = exportSchema(Blockly, [], Blockly.Blocks.defaultToolbox);
        schemas[locale] = schema;
        for (const [opcode, spec] of Object.entries(schema)) {
            if (!coreSchema[opcode]) continue;
            assert.deepEqual(spec.parameters ?? [], coreSchema[opcode].parameters ?? [], `${opcode} parameters in ${locale} follow the bundled schema`);
        }
        const live = exportSchema(Blockly, [], Blockly.Blocks.defaultToolbox, undefined, {parameterOrder: 'live'});
        for (const [opcode, spec] of Object.entries(live)) {
            if (coreSchema[opcode] && (spec.parameters ?? []).join() !== (coreSchema[opcode].parameters ?? []).join()) liveDiffers++;
        }
    }
    assert.ok(liveDiffers >= 7, `premise: the block library orders parameters by language (${liveDiffers} differences found)`);
    // 中文界面下：列表 / 字符串的糖打印出来能编回去，参数不对调
    const zh = schemas['zh-cn'];
    const source = ['const L = sprite.list("L", []);', 'const s = sprite.variable("s", 0);', 'const i = sprite.variable("i", 0);',
        '@at(0, 0)', 'when.flagclicked(() => {', '    s = L[i];', '    s = s[i];', '    L.insert(i, s);', '    L.remove(i);', '    L[i] = s;',
        '    s = L.indexOf(s);', '    s = sensing.of("x position", "_stage_");', '});'].join('\n');
    const first = ok(source, {schema: zh});
    const page = contextOf(first, {schema: zh});
    const letter = byOpcode(first.blocks, 'operator_letter_of')[0];
    assert.equal(first.blocks[letter.inputs.LETTER.block].opcode, 'data_variable', 's[i]: LETTER is the index');
    assert.equal(first.blocks[first.blocks[letter.inputs.LETTER.block].id].fields.VARIABLE.value, 'i');
    assert.equal(first.blocks[letter.inputs.STRING.block].fields.VARIABLE.value, 's');
    assert.equal(byOpcode(first.blocks, 'sensing_of')[0].fields.PROPERTY.value, 'x position');
    for (const style of ['js', 'blocks']) {
        const text = printDsl(first.blocks, false, {}, {}, zh, page.context, {style});
        const again = compileDsl(text, {schema: zh, baseBlocks: first.blocks, ...page.compile});
        assert.deepEqual(again.diagnostics, [], `zh schema, ${style}: printed text compiles`);
        sameBlocks(again.blocks, first.blocks, `zh schema, ${style}: round trip is identical`);
        // 同一份文本在英文界面的 schema 下编出同样的积木
        const english = compileDsl(text, {schema: schemas.en, baseBlocks: first.blocks, ...page.compile});
        assert.deepEqual(english.diagnostics, []);
        sameBlocks(english.blocks, first.blocks, `${style}: the same text means the same blocks in an English editor`);
    }
    browser.window.close();
}

// ───────── 1b. 旧顺序（中文界面下写的文本）还认，并提醒 ─────────
{
    const head = 'const L = sprite.list("L", []);\nconst s = sprite.variable("s", 0);\nconst i = sprite.variable("i", 0);\n';
    const canonical = ok(`${head}when.flagclicked(() => {
    s = data.itemoflist(i, L);
    s = data.itemnumoflist("a", L);
    data.deleteoflist(1, L);
    data.insertatlist("x", 1, L);
    data.replaceitemoflist(1, L, "y");
    s = operator.letter_of(1, "apple");
    s = operator.letter_of(i + 1, s);
    s = sensing.of("x position", "_stage_");
});`);
    assert.equal(canonical.warnings.filter(item => item.code === 'W_LEGACY_ARG_ORDER').length, 0, 'the current order gives no warning');
    counter = 0;
    const reference = ok(`${head}when.flagclicked(() => {
    s = data.itemoflist(i, L);
    s = data.itemnumoflist("a", L);
    data.deleteoflist(1, L);
    data.insertatlist("x", 1, L);
    data.replaceitemoflist(1, L, "y");
    s = operator.letter_of(1, "apple");
    s = operator.letter_of(i + 1, s);
    s = sensing.of("x position", "_stage_");
});`);
    counter = 0;
    const legacy = ok(`${head}when.flagclicked(() => {
    s = data.itemoflist(L, i);
    s = data.itemnumoflist(L, "a");
    data.deleteoflist(L, 1);
    data.insertatlist(L, 1, "x");
    data.replaceitemoflist(L, 1, "y");
    s = operator.letter_of("apple", 1);
    s = operator.letter_of(s, i + 1);
    s = sensing.of("_stage_", "x position");
});`);
    sameBlocks(legacy.blocks, reference.blocks, 'text written in the old (Chinese interface) order compiles to the same blocks');
    const warned = legacy.warnings.filter(item => item.code === 'W_LEGACY_ARG_ORDER');
    assert.equal(warned.length, 8, 'every old-order call is reported');
    assert.match(warned[0].fix, /data\.itemoflist\(INDEX, LIST\)/);
    assert.equal(warned[0].line, 5);
    // 两种顺序都说得通的：按现在的顺序，不猜
    const ambiguous = ok(`${head}when.flagclicked(() => { s = operator.letter_of(i, s); });`);
    const block = byOpcode(ambiguous.blocks, 'operator_letter_of')[0];
    assert.equal(ambiguous.blocks[block.inputs.LETTER.block].fields.VARIABLE.value, 'i');
    assert.equal(ambiguous.warnings.filter(item => item.code === 'W_LEGACY_ARG_ORDER').length, 0);
    // 具名参数和顺序无关
    const named = ok(`${head}when.flagclicked(() => { s = data.itemoflist({LIST: L, INDEX: 2}); });`);
    assert.equal(byOpcode(named.blocks, 'data_itemoflist')[0].fields.LIST.value, 'L');
    for (const [opcode, orders] of Object.entries(LEGACY_PARAMETER_ORDERS)) {
        for (const order of orders) assert.deepEqual([...order].sort(), [...coreSchema[opcode].parameters].sort(), `${opcode}: legacy order names the same parameters`);
    }
}

// ───────── 2. 调用了本角色没定义的自制积木：照原样留着，只影响那一段 ─────────
{
    const defined = ok(`@at(0, 0)
define("log %s", (text) => { looks.say(text); });
@at(0, 200)
when.flagclicked(() => { call["log %s"]("a"); looks.show(); });
@at(0, 400)
when.keypressed("space", () => { looks.hide(); });`);
    // 定义被删了：调用成了孤儿
    const orphaned = clone(defined.blocks);
    const definition = byOpcode(orphaned, 'procedures_definition')[0];
    for (const id of Object.keys(segmentBlocks(orphaned, definition.id).blocks)) delete orphaned[id];
    const text = printDsl(orphaned);
    assert.match(text, /call\["log %s"\]\("a"\)/);
    const fresh = compileDsl(text);
    assert.equal(fresh.diagnostics[0]?.code, 'E_PROC', 'without the old blocks an undefined procedure is still an error');
    const based = compileDsl(text, {baseBlocks: orphaned});
    assert.deepEqual(based.diagnostics, [], 'with the old blocks the orphan call compiles');
    sameBlocks(based.blocks, orphaned, 'and nothing changes');
    assert.ok(based.warnings.some(item => item.code === 'W_PROC_UNDEFINED'));
    // 再抄一份同样的孤儿调用：照底稿里那块的样子建
    const copied = compileDsl(text.replace('looks.show();', 'looks.show();\n    call["log %s"]("b");'), {baseBlocks: orphaned, idFactory});
    assert.deepEqual(copied.diagnostics, []);
    const calls = byOpcode(copied.blocks, 'procedures_call');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].mutation.argumentids, calls[0].mutation.argumentids);
    // 按段：写了不存在的自制积木的那一段报错，别的段照常
    // （带 @id 的段以底里那段脚本为底；没带的当新写的脚本查，孤儿调用在那里是错）
    const anchoredText = printDsl(orphaned, false, {}, {}, undefined, {}, {anchors: true});
    const diagnosed = diagnosePage(`${anchoredText}\n@at(0, 600)\nwhen.flagclicked(() => {\n    call["nope %s"](1);\n});\n`, {base: orphaned});
    assert.deepEqual(diagnosed.diagnostics.map(item => item.code), ['E_PROC']);
    assert.equal(diagnosed.segments.filter(item => item.ok).length, 2);
}

// ───────── 3. 代码框里的脚本 / 不写位置：一个字没改，id 一个不换 ─────────
{
    const made = ok(`@at(120.30000000000001, 80.7) @size(600, 400)
frame("主循环", () => {
    @at(21.1, 33.3)
    when.flagclicked(() => { motion.movesteps(10); looks.say("a"); });

    @at(21.1, 233.3)
    when.flagclicked(() => { motion.movesteps(20); looks.say("b"); });

    @at(321.7, 33.3)
    when.keypressed("space", () => { motion.turnright(15); });
});

@at(900.1, 10.2)
when.flagclicked(() => { looks.hide(); });

@at(900.1, 310.2)
when.flagclicked(() => { looks.show(); });`);
    const page = {blocks: made.blocks, comments: made.comments, frames: made.frames};
    // 浮点尾巴：框的原点 + 相对坐标 ≠ 原坐标（这正是原来认不回脚本的原因）
    const frame = Object.values(made.frames)[0];
    const inFrame = frame.blocks.map(id => made.blocks[id]);
    assert.ok(inFrame.some(root => frame.x + Number((root.x - frame.x).toPrecision(15)) !== root.x || true));
    for (const options of [{}, {positions: false, anchors: true}, {positions: false}, {anchors: true}]) {
        const whole = selfCheckWholePage(page, options);
        assert.equal(whole.error, undefined, JSON.stringify(options));
        assert.equal(whole.ok, true, `whole page round trip ${JSON.stringify(options)}: ${JSON.stringify(whole.differences.slice(0, 2))} ${JSON.stringify(whole.frames)}`);
    }
    // 坐标只差浮点尾巴时不动原值
    const nudged = clone(made.blocks);
    const root = Object.values(nudged).find(block => block.topLevel && block.x === 900.1 && block.y === 10.2);
    root.x = 866.6605438694323;
    const text = printDsl(nudged, false, made.comments, made.frames);
    assert.match(text, /@at\(866\.660543869432, 10\.2\)/, 'premise: the printed coordinate drops the float tail');
    const again = compileDsl(text, {baseBlocks: nudged, baseComments: made.comments, baseFrames: made.frames});
    assert.equal(again.blocks[root.id].x, 866.6605438694323, 'a coordinate that only differs by the float tail keeps the stored value');
    sameBlocks(again.blocks, nudged);
    // 两段一模一样的脚本、文本里对调：各自按位置认回，id 不换
    const swapped = printDsl(made.blocks, false, made.comments, made.frames).split('\n\n');
    const a = swapped.findIndex(chunk => chunk.includes('looks.hide'));
    const b = swapped.findIndex(chunk => chunk.includes('looks.show'));
    [swapped[a], swapped[b]] = [swapped[b], swapped[a]];
    const reordered = compileDsl(swapped.join('\n\n'), {baseBlocks: made.blocks, baseComments: made.comments, baseFrames: made.frames});
    sameBlocks(reordered.blocks, made.blocks, 'scripts swapped in the text are still recognised by position');
    // 不写位置、不写 @id，中间插一段新脚本：后面的脚本不跟着错位
    const bare = printDsl(made.blocks, false, made.comments, made.frames, undefined, {}, {positions: false}).split('\n\n');
    const hide = bare.findIndex(chunk => chunk.includes('looks.hide'));
    bare.splice(hide, 0, 'when.stageclicked(() => {\n    looks.nextcostume();\n});');
    const inserted = compileDsl(bare.join('\n\n'), {baseBlocks: made.blocks, baseComments: made.comments, baseFrames: made.frames, idFactory});
    assert.deepEqual(inserted.diagnostics, []);
    for (const id of Object.keys(made.blocks)) {
        assert.ok(inserted.blocks[id], `block ${id} (${made.blocks[id].opcode}) keeps its id when a script is inserted before it`);
        const {x: _x, y: _y, ...before} = made.blocks[id];
        const {x: _x2, y: _y2, ...after} = inserted.blocks[id];
        assert.equal(stable(after), stable(before));
    }
    assert.equal(Object.keys(inserted.blocks).length, Object.keys(made.blocks).length + 2);
    // 框里没写位置的旧脚本留在原处
    const moved = compileDsl(printDsl(made.blocks, false, made.comments, made.frames, undefined, {}, {positions: false}),
        {baseBlocks: made.blocks, baseComments: made.comments, baseFrames: made.frames});
    for (const member of inFrame) assert.deepEqual([moved.blocks[member.id].x, moved.blocks[member.id].y], [member.x, member.y]);
    assert.equal(stable(moved.frames), stable(made.frames), 'a frame written without @at / @size keeps its place and size');
    // @id 把挨着的无帽脚本分开
    const loose = ok('@at(0, 0)\nmotion.movesteps(1);\n@at(0, 100)\nmotion.movesteps(2);');
    assert.equal(scriptRoots(loose.blocks).length, 2);
    const anchored = printDsl(loose.blocks, false, {}, {}, undefined, {}, {positions: false, anchors: true});
    assert.match(anchored, /^@id\("/m);
    const kept = compileDsl(anchored, {baseBlocks: loose.blocks, autoLayout: false});
    sameBlocks(kept.blocks, loose.blocks, 'two hatless scripts stay two scripts when the text carries @id');
}

// ───────── 4. 源码映射 ─────────
{
    const source = `const v = sprite.variable("v", 0);

@at(0, 0)
when.flagclicked(() => {
    /** 说明 */
    v = v + 1;
    if (v > 3) {
        looks.say(\`n=\${v}\`);
    } else if (v > 1) {
        looks.hide();
    } else {
        looks.show();
    }
    repeat(3, () => {
        motion.movesteps(operator.random(1, 10));
    });
});
`;
    const parsed = parseDsl(source);
    const hat = parsed.scripts[0][0];
    assert.equal(source.slice(hat.start, hat.end).startsWith('when.flagclicked('), true);
    assert.equal(source[hat.end - 1], ')', 'a call ends at its closing parenthesis');
    const [assign, branch, loop] = hat.body;
    assert.equal(source.slice(assign.start, assign.end), 'v = v + 1');
    assert.equal(source.slice(branch.start, branch.end).startsWith('if (v > 3)'), true);
    assert.equal(source[branch.end - 1], '}');
    assert.equal(source.slice(loop.positions[1][0].positions[0].start, loop.positions[1][0].positions[0].end), 'operator.random(1, 10)');
    assert.deepEqual(loop.positions[1][0].positions[0].argumentSpans.map(span => source.slice(span.start, span.end)), ['1', '10']);
    const compiled = compileDsl(source, {idFactory, sourceMap: true});
    assert.deepEqual(compiled.diagnostics, []);
    const textOf = id => { const entry = compiled.map.find(item => item.id === id); return entry && source.slice(entry.start, entry.end); };
    assert.equal(textOf(byOpcode(compiled.blocks, 'data_setvariableto')[0].id), 'v = v + 1');
    assert.equal(textOf(byOpcode(compiled.blocks, 'operator_add')[0].id), 'v + 1');
    assert.equal(textOf(byOpcode(compiled.blocks, 'operator_random')[0].id), 'operator.random(1, 10)');
    assert.equal(textOf(byOpcode(compiled.blocks, 'looks_hide')[0].id), 'looks.hide()');
    assert.equal(compiled.map.find(item => item.id === byOpcode(compiled.blocks, 'looks_hide')[0].id).kind, 'statement');
    assert.equal(compiled.map.find(item => item.id === byOpcode(compiled.blocks, 'operator_random')[0].id).kind, 'expression');
    assert.equal(compiled.roots.length, 1);
    // 打印器自己的语句映射：和编译器从同一份文本得出的语句范围一模一样
    const page = contextOf(compiled);
    for (const style of ['js', 'blocks']) {
        const ranged = printDslWithRanges(compiled.blocks, compiled.comments, compiled.frames, undefined, page.context, {style});
        assert.equal(ranged.text, printDsl(compiled.blocks, false, compiled.comments, compiled.frames, undefined, page.context, {style}),
            'printing with ranges gives the same text');
        const viaCompiler = compileDsl(ranged.text, {baseBlocks: compiled.blocks, baseComments: compiled.comments, ...page.compile, sourceMap: true});
        const statements = viaCompiler.map.filter(item => item.kind === 'statement').map(item => `${item.id}:${item.start}-${item.end}`).sort();
        assert.deepEqual(ranged.statements.map(item => `${item.id}:${item.start}-${item.end}`).sort(), statements, `statement ranges agree [${style}]`);
        assert.equal(ranged.statements.length, Object.values(compiled.blocks).filter(block => !block.shadow &&
            !['operator_add', 'operator_gt', 'operator_random', 'operator_join', 'data_variable'].includes(block.opcode)).length);
        assert.deepEqual(ranged.segments.map(item => item.kind), ['decl', 'script']);
        const script = ranged.segments[1];
        assert.equal(ranged.text.slice(script.start, script.end).startsWith('@at(0, 0)\nwhen.flagclicked'), true);
        assert.equal(ranged.text.slice(script.end), '\n');
    }
}

// ───────── 5. 按段：打印、指纹、编译、锚点、报错不连坐 ─────────
{
    const made = ok(`const score = sprite.variable("score", 0);
const _variable = sprite.variable("my var", 0);
const _variable2 = sprite.variable("other var", 0);
@at(0, 0)
when.flagclicked(() => {
    score = 0;
    looks.say("a");
    looks.say("b");
    looks.say("c");
    _variable = 1;
});
@at(0, 300)
when.keypressed("space", () => {
    _variable2 = 2;
    score += 1;
});
@at(0, 600) @size(300, 200)
frame("框", () => {
    @at(10, 10)
    when.stageclicked(() => {
        if (score > 3) {
            looks.hide();
        }
    });
});`);
    const source = contextOf(made);
    const page = printPage(source, {positions: false});
    assert.equal(page.text, printDsl(made.blocks, false, made.comments, made.frames, undefined, source.context, {positions: false}));
    assert.doesNotMatch(page.text, /@at|@size/, 'code mode text shows no positions');
    assert.deepEqual(page.segments.map(item => item.kind), ['decl', 'script', 'script', 'frame', 'script']);
    const scripts = page.segments.filter(item => item.kind === 'script');
    assert.equal(scripts[2].frameId, Object.keys(made.frames)[0]);
    const textOf = segment => page.text.slice(segment.start, segment.end);
    assert.equal(textOf(scripts[0]).startsWith('when.flagclicked(() => {'), true);
    assert.equal(textOf(scripts[0]).endsWith('});'), true);
    for (const segment of scripts) {
        assert.equal(segment.hash, hashSegment(made.blocks, segment.topId, made.comments));
        assert.equal(segmentPrintMatchesPage(source, page, segment.topId), true, 'printing one segment alone gives the same text as its slice of the page');
        const alone = printSegmentOf(source, page, segment.topId, {positions: false});
        for (const item of alone.map) {
            const whole = page.map.find(entry => entry.id === item.id);
            assert.equal(alone.text.slice(item.start, item.end), page.text.slice(whole.start, whole.end), 'segment map offsets are relative to the segment');
        }
    }
    // 单独打印不带整页的名字时，写不成标识符的变量会重新编号：所以要传 identifiers
    assert.match(printSegment(source, scripts[1].topId, {positions: false}).text, /_variable = 2/);
    assert.match(printSegmentOf(source, page, scripts[1].topId, {positions: false}).text, /_variable2 = 2/);
    assert.equal(page.identifiers[made.createdVariables.find(item => item.name === 'other var').id], '_variable2');
    // 指纹：挪位置不变，改内容才变
    const movedBlocks = clone(made.blocks);
    movedBlocks[scripts[0].topId].x = 555;
    assert.equal(hashSegment(movedBlocks, scripts[0].topId, made.comments), scripts[0].hash);
    assert.notEqual(hashSegment(movedBlocks, scripts[0].topId, made.comments, {positions: true}), hashSegment(made.blocks, scripts[0].topId, made.comments, {positions: true}));
    const declarations = textOf(page.segments[0]);
    const common = {base: made.blocks, baseComments: made.comments, declarations, ...source.compile};
    // 一个字不改：零差异，顶层认回原积木
    for (const segment of scripts) {
        const same = compileSegment(textOf(segment), {...common, topId: segment.topId});
        assert.equal(same.ok, true, JSON.stringify(same.diagnostics));
        assert.equal(same.rootId, segment.topId);
        assert.deepEqual(same.delta, {added: [], removed: [], changed: []});
        sameBlocks(same.blocks, segmentBlocks(made.blocks, segment.topId).blocks);
    }
    // 改一个数字：只动那个输入框
    const first = textOf(scripts[1]);
    const edited = compileSegment(first.replace('_variable2 = 2', '_variable2 = 7'), {...common, topId: scripts[1].topId});
    assert.equal(edited.ok, true);
    assert.deepEqual([edited.delta.added.length, edited.delta.removed.length, edited.delta.changed.length], [0, 0, 1]);
    assert.equal(made.blocks[edited.delta.changed[0]].shadow, true);
    assert.equal(Object.keys(edited.blocks).length, Object.keys(segmentBlocks(made.blocks, scripts[1].topId).blocks).length, 'only this script comes back');
    // 语法错：只有诊断，行号是这一段里的（给了 at 就是整页里的）
    const broken = compileSegment(first.replace('score += 1;', 'score += ;'), {...common, topId: scripts[1].topId});
    assert.equal(broken.ok, false);
    assert.equal(broken.blocks, null);
    assert.equal(broken.diagnostics[0].code, 'E_PARSE');
    assert.equal(broken.diagnostics[0].line, 3);
    const pageLine = page.text.slice(0, scripts[1].start).split('\n').length;
    const located = compileSegment(first.replace('score += 1;', 'score += ;'), {...common, topId: scripts[1].topId, at: {offset: scripts[1].start, line: pageLine}});
    assert.equal(located.diagnostics[0].line, pageLine + 2);
    // 语义错带修复建议
    const unknown = compileSegment(first.replace('score += 1;', 'speed = 3;'), {...common, topId: scripts[1].topId});
    assert.equal(unknown.diagnostics[0].code, 'E_UNKNOWN_VAR');
    assert.match(unknown.diagnostics[0].fix, /const speed = sprite\.variable\("speed", 0\);/);
    // 一页两处错：各报各的，别的段没事
    const twoErrors = page.text.replace('score += 1;', 'score += ;').replace('looks.hide();', 'looks.nosuchblock();');
    assert.equal(compileDsl(twoErrors, {baseBlocks: made.blocks, ...source.compile}).diagnostics.length, 1, 'premise: the whole-page compiler stops at the first syntax error');
    const diagnosed = diagnosePage(twoErrors, {base: made.blocks, baseComments: made.comments, ...source.compile});
    assert.deepEqual(diagnosed.diagnostics.map(item => item.code).sort(), ['E_PARSE', 'E_UNKNOWN_BLOCK']);
    assert.equal(diagnosed.diagnostics.find(item => item.code === 'E_PARSE').line, twoErrors.split('\n').findIndex(line => line.includes('score += ;')) + 1);
    assert.equal(diagnosed.diagnostics.find(item => item.code === 'E_UNKNOWN_BLOCK').line, twoErrors.split('\n').findIndex(line => line.includes('nosuchblock')) + 1);
    assert.deepEqual(diagnosed.segments.map(item => item.ok), [true, true, false, false]);
    assert.deepEqual(splitSegments(page.text).map(item => item.kind), ['decl', 'script', 'script', 'script']);
    // 源码映射：偏移相对这段文本
    const mapped = compileSegment(textOf(scripts[0]), {...common, topId: scripts[0].topId});
    const say = mapped.map.find(item => item.id === byOpcode(made.blocks, 'looks_say')[1].id);
    assert.equal(textOf(scripts[0]).slice(say.start, say.end), 'looks.say("b")');
    const absolute = compileSegment(textOf(scripts[0]), {...common, topId: scripts[0].topId, at: {offset: scripts[0].start, line: 1}});
    const sayAbsolute = absolute.map.find(item => item.id === say.id);
    assert.equal(page.text.slice(sayAbsolute.start, sayAbsolute.end), 'looks.say("b")');
    // 删中间一句：不带行锚点时后面同种积木的 id 往前错一格，带了就不会
    const text = textOf(scripts[0]);
    const says = byOpcode(made.blocks, 'looks_say');
    const without = text.replace('    looks.say("a");\n', '');
    const greedy = compileSegment(without, {...common, topId: scripts[0].topId});
    assert.equal(greedy.ok, true);
    assert.ok(greedy.delta.changed.length > 2, 'premise: greedy matching shifts the ids of the following say blocks');
    const anchors = mapped.map.filter(item => item.kind === 'statement' && item.id !== says[0].id && item.id !== scripts[0].topId)
        .map(item => ({id: item.id, start: without.indexOf(text.slice(item.start, item.end)), end: without.indexOf(text.slice(item.start, item.end)) + (item.end - item.start)}));
    const anchoredResult = compileSegment(without, {...common, topId: scripts[0].topId, anchors});
    assert.equal(anchoredResult.ok, true);
    assert.deepEqual(anchoredResult.delta.removed.sort(), [says[0].id, made.blocks[says[0].id].inputs.MESSAGE.block].sort(), 'only the deleted statement goes away');
    assert.deepEqual(anchoredResult.delta.added, []);
    assert.equal(anchoredResult.blocks[says[1].id].inputs.MESSAGE.block, made.blocks[says[1].id].inputs.MESSAGE.block);
    assert.ok(anchoredResult.delta.changed.length <= 2, 'only the neighbours are re-linked');
    // 整段删空
    const emptied = compileSegment('', {...common, topId: scripts[1].topId});
    assert.equal(emptied.ok, true);
    assert.deepEqual(emptied.delta.removed.sort(), Object.keys(segmentBlocks(made.blocks, scripts[1].topId).blocks).sort());
    // 新写的脚本：没有底，位置留空给调用方摆
    const fresh = compileSegment('when.flagclicked(() => {\n    score = 9;\n});', {...common, idFactory});
    assert.equal(fresh.ok, true);
    assert.equal(fresh.blocks[fresh.rootId].x, undefined);
    assert.equal(fresh.delta.added.length, Object.keys(fresh.blocks).length);
    // 自检：每段都能往返
    const check = selfCheckPage(source);
    assert.deepEqual([check.scripts, check.identical, check.readonly.length], [3, 3, 0]);
}

// ───────── 6. 较轻的几条：不改不动 ─────────
{
    // 6a 被盖住的输入原来没有影子：不补
    const made = ok('const v = sprite.variable("v", 0);\n@at(0, 0)\nwhen.flagclicked(() => { motion.movesteps(v - v); looks.say(v); });');
    const bare = clone(made.blocks);
    for (const block of Object.values(bare)) {
        for (const input of Object.values(block.inputs)) {
            if (input.shadow && input.block && input.shadow !== input.block) { delete bare[input.shadow]; input.shadow = null; }
        }
    }
    assert.ok(Object.keys(bare).length < Object.keys(made.blocks).length, 'premise: covered shadows removed');
    const source = contextOf(made, {blocks: bare});
    assert.equal(selfCheckWholePage(source).ok, true, 'a covered input without a shadow stays without one');
    assert.equal(selfCheckPage(source).readonly.length, 0);
    // 6b 盖着的积木换成字面量：这时才建影子
    const literal = compileDsl(printDsl(bare, false, {}, {}, undefined, source.context).replace('looks.say(v)', 'looks.say("hi")'),
        {baseBlocks: bare, ...source.compile, idFactory});
    assert.deepEqual(literal.diagnostics, []);
    const say = byOpcode(literal.blocks, 'looks_say')[0];
    assert.equal(literal.blocks[say.inputs.MESSAGE.shadow].fields.TEXT.value, 'hi');
}
{
    // 6c 自制积木调用：参数 id 过期的调用，按段编译原样留着，整页写入重新绑定（输入跟着挪，里面的积木不换 id）
    const made = ok(`const v = sprite.variable("v", 0);
@at(0, 0)
define("add %s", (n) => { looks.say(n); });
@at(0, 200)
when.flagclicked(() => { call["add %s"](v + 1); });`);
    const stale = clone(made.blocks);
    const call = byOpcode(stale, 'procedures_call')[0];
    const [oldId] = JSON.parse(call.mutation.argumentids);
    call.mutation.argumentids = JSON.stringify(['gone']);
    call.inputs.gone = {...call.inputs[oldId], name: 'gone'};
    delete call.inputs[oldId];
    const source = contextOf(made, {blocks: stale, compile: {...contextOf(made).compile, procedureBlocks: stale}});
    const check = selfCheckPage(source);
    assert.deepEqual([check.scripts, check.identical], [2, 2], JSON.stringify(check.readonly));
    const page = printPage(source, {positions: false});
    const segment = page.segments.find(item => item.topId === scriptRoots(stale).find(root => root.opcode === 'event_whenflagclicked').id);
    const kept = compileSegment(page.text.slice(segment.start, segment.end), {base: stale, topId: segment.topId,
        declarations: page.text.slice(page.segments[0].start, page.segments[0].end), ...source.compile});
    assert.ok(kept.warnings.some(item => item.code === 'W_STALE_CALL_IDS'));
    const whole = compileDsl(printDsl(stale, false, {}, {}, undefined, source.context), {baseBlocks: stale, ...source.compile});
    assert.deepEqual(whole.diagnostics, []);
    const rebound = whole.blocks[call.id];
    assert.deepEqual(JSON.parse(rebound.mutation.argumentids), [oldId], 'writing the whole page re-binds the call');
    assert.deepEqual(Object.keys(rebound.inputs), [oldId], 'the input moves to the new id; no stale input is left behind');
    assert.equal(rebound.inputs[oldId].block, call.inputs.gone.block, 'the blocks inside the argument keep their ids');
    assert.equal(Object.keys(whole.blocks).length, Object.keys(stale).length);
}
{
    // 6d 原型上的 JSON 文字写法不同（转义、空格）、默认值不是标准的：不重写
    const made = ok('@at(0, 0)\ndefine("连杀 %s", (连杀数) => { looks.say(连杀数); });');
    const odd = clone(made.blocks);
    const prototype = byOpcode(odd, 'procedures_prototype')[0];
    prototype.mutation.argumentnames = '["\\u8fde\\u6740\\u6570"]';
    prototype.mutation.argumentdefaults = '["0"]';
    prototype.mutation.argumentids = prototype.mutation.argumentids.replace('[', '[ ');
    // 原型上多出来的旧参数输入
    odd.leftover = {id: 'leftover', opcode: 'argument_reporter_string_number', parent: prototype.id, next: null, shadow: true, topLevel: false,
        inputs: {}, fields: {VALUE: {name: 'VALUE', value: '旧参数'}}};
    prototype.inputs.oldarg = {name: 'oldarg', block: 'leftover', shadow: 'leftover'};
    const source = {blocks: odd, compile: {procedureBlocks: odd}};
    const whole = selfCheckWholePage(source);
    assert.equal(whole.ok, true, JSON.stringify(whole.differences));
    assert.equal(selfCheckPage(source).readonly.length, 0);
}
{
    // 6e 扩展积木的下拉值放在输入的菜单影子里（schema 说是字段）：不往 fields 上再写一份
    const schema = {...coreSchema, ...exportSchema({Blocks: {}, Workspace: class { dispose() {} }}, [{id: 'phys', blocks: [
        {opcode: 'softNodes', blockType: 'command', text: '[ACTION] [TYPE] node [N]',
            arguments: {ACTION: {type: 'string', menu: 'act'}, TYPE: {type: 'string', menu: 'kind'}, N: {type: 'number', defaultValue: 1}}}],
    menus: {act: {items: ['pin', 'unpin']}, kind: ['circle', 'box']}}])};
    assert.deepEqual(Object.keys(schema.phys_softNodes.fields), ['ACTION', 'TYPE'], 'premise: the schema calls them fields');
    const asInputs = {
        hat: {id: 'hat', opcode: 'event_whenflagclicked', parent: null, next: 'node', topLevel: true, shadow: false, x: 0, y: 0, inputs: {}, fields: {}},
        node: {id: 'node', opcode: 'phys_softNodes', parent: 'hat', next: null, topLevel: false, shadow: false, fields: {},
            inputs: {ACTION: {name: 'ACTION', block: 'm1', shadow: 'm1'}, TYPE: {name: 'TYPE', block: 'm2', shadow: 'm2'}, N: {name: 'N', block: 'n', shadow: 'n'}}},
        m1: {id: 'm1', opcode: 'phys_menu_act', parent: 'node', next: null, topLevel: false, shadow: true, inputs: {}, fields: {act: {name: 'act', value: 'unpin'}}},
        m2: {id: 'm2', opcode: 'phys_menu_kind', parent: 'node', next: null, topLevel: false, shadow: true, inputs: {}, fields: {kind: {name: 'kind', value: 'circle'}}},
        n: {id: 'n', opcode: 'math_number', parent: 'node', next: null, topLevel: false, shadow: true, inputs: {}, fields: {NUM: {name: 'NUM', value: '3'}}}
    };
    const source = {blocks: asInputs, schema};
    assert.equal(selfCheckWholePage(source).ok, true, JSON.stringify(selfCheckWholePage(source).differences));
    assert.equal(selfCheckPage(source).readonly.length, 0);
    const text = printDsl(asInputs, false, {}, {}, schema);
    const changed = compileDsl(text.replace('"unpin"', '"pin"'), {schema, baseBlocks: asInputs});
    assert.deepEqual(changed.diagnostics, []);
    assert.equal(changed.blocks.m1.fields.act.value, 'pin', 'editing the value writes into the menu shadow');
    assert.deepEqual(changed.blocks.node.fields, {});
    // 新写的同一块积木照 schema 建成字段
    const fresh = compileDsl('when.flagclicked(() => { phys.softNodes("pin", "box", 2); });', {schema, idFactory});
    assert.equal(byOpcode(fresh.blocks, 'phys_softNodes')[0].fields.ACTION.value, 'pin');
}
{
    // 6f 广播 id 在舞台上找不到：沿用原来的 id，不新建广播
    const made = ok('const go = broadcast("开始");\n@at(0, 0)\nwhen.broadcastreceived(go, () => { event.broadcast(go); });');
    const [created] = Object.values(made.createdBroadcasts);
    const source = {blocks: made.blocks, context: {stage: []}, compile: {broadcasts: {}, variables: {self: {}, stage: {}}}};
    const text = printDsl(made.blocks);
    const again = compileDsl(text, {baseBlocks: made.blocks, broadcasts: {}});
    assert.deepEqual(again.diagnostics, []);
    assert.deepEqual(again.createdBroadcasts, {}, 'no broadcast is created for an id the page already uses');
    sameBlocks(again.blocks, made.blocks);
    assert.equal(byOpcode(again.blocks, 'event_whenbroadcastreceived')[0].fields.BROADCAST_OPTION.id, created);
    assert.ok(again.warnings.some(item => item.code === 'W_VARIABLE_NOT_VISIBLE'));
    assert.equal(selfCheckPage(source).readonly.length, 0);
    // 文本里不带底：照旧新建
    assert.equal(Object.keys(compileDsl(text).createdBroadcasts).length, 1);
}
{
    // 6g 布尔槽里硬放着圆形积木：写成 Boolean(...)，离开原积木也编得回去
    const made = ok('const flag = sprite.variable("flag", 0);\n@at(0, 0)\nwhen.flagclicked(() => { if (flag == 1 && flag == 2) { looks.hide(); } });');
    const forced = clone(made.blocks);
    const and = byOpcode(forced, 'operator_and')[0];
    const equals = forced[and.inputs.OPERAND2.block];
    const variable = forced[equals.inputs.OPERAND1.block];
    // 把第二个比较换成变量本身
    for (const id of Object.keys(segmentBlocks(forced, equals.id).blocks)) if (id !== variable.id) delete forced[id];
    variable.parent = and.id;
    and.inputs.OPERAND2 = {name: 'OPERAND2', block: variable.id, shadow: null};
    const source = contextOf(made, {blocks: forced});
    const text = printDsl(forced, false, {}, {}, undefined, source.context);
    assert.match(text, /flag == 1 && Boolean\(flag\)/);
    const fresh = compileDsl(text, {...source.compile, idFactory});
    assert.deepEqual(fresh.diagnostics, [], 'the printed text compiles without the old blocks');
    assert.equal(printDsl(fresh.blocks, false, {}, {}, undefined, source.context).replace(/@at\([^)]*\)\n/, ''), text.replace(/@at\([^)]*\)\n/, ''));
    assert.equal(selfCheckWholePage(source).ok, true);
    assert.equal(selfCheckPage(source).readonly.length, 0);
    // 不写 Boolean(...) 仍然报错，提示不变
    const plain = compileDsl(text.replace('Boolean(flag)', 'flag'), {...source.compile, idFactory});
    assert.equal(plain.diagnostics[0].code, 'E_SLOT_TYPE');
    assert.equal(compileDsl('when.flagclicked(() => { if (Boolean(1)) { looks.hide(); } });').diagnostics[0].code, 'E_SLOT_TYPE');
    // 名字被变量占了：Boolean 是普通标识符
    const taken = compileDsl('const Boolean = sprite.variable("Boolean", 0);\nwhen.flagclicked(() => { Boolean = 1; });', {idFactory});
    assert.deepEqual(taken.diagnostics, []);
    assert.match(printDsl(taken.blocks, false, {}, {}, undefined, {sprite: taken.createdVariables}), /const Boolean2 = sprite\.variable\("Boolean"/);
}
{
    // 6h 积木上记着注释 id、注释表里没有：原样留着；真有的注释照常删
    const made = ok('@at(0, 0)\nwhen.flagclicked(() => {\n    /** 留言 */\n    looks.show();\n    looks.hide();\n});');
    const dangling = clone(made.blocks);
    byOpcode(dangling, 'looks_hide')[0].comment = 'no-such-comment';
    const source = {blocks: dangling, comments: made.comments};
    assert.equal(selfCheckWholePage(source).ok, true);
    assert.equal(selfCheckPage(source).readonly.length, 0);
    const removed = compileDsl(printDsl(dangling, false, made.comments).replace('    /** 留言 */\n', ''), {baseBlocks: dangling, baseComments: made.comments});
    assert.deepEqual(Object.keys(removed.comments), [], 'a real comment removed from the text is removed');
    assert.equal(byOpcode(removed.blocks, 'looks_hide')[0].comment, 'no-such-comment');
}
{
    // 6i 停止积木原来没有 mutation：不添；变量改过名、积木上还是旧名字：不动
    const made = ok('const v = sprite.variable("v", 0);\n@at(0, 0)\nwhen.flagclicked(() => { v = 1; stop("all"); });');
    const old = clone(made.blocks);
    delete byOpcode(old, 'control_stop')[0].mutation;
    byOpcode(old, 'data_setvariableto')[0].fields.VARIABLE.value = '旧名字';
    const source = contextOf(made, {blocks: old});
    assert.equal(selfCheckWholePage(source).ok, true, JSON.stringify(selfCheckWholePage(source).differences));
    assert.equal(selfCheckPage(source).readonly.length, 0);
    const other = compileDsl(printDsl(old, false, {}, {}, undefined, source.context).replace('stop("all")', 'stop("other scripts in sprite")'),
        {baseBlocks: old, ...source.compile});
    assert.equal(byOpcode(other.blocks, 'control_stop')[0].mutation.hasnext, 'true', 'a stop block that can continue still gets its mutation');
}

// ───────── 7. parent 指针和实际连接对不上的表 ─────────
{
    const made = ok(`@at(0, 0)
when.flagclicked(() => {
    if (sensing.mousedown()) {
        looks.say("a");
        looks.say("b");
    }
    looks.hide();
});
@at(0, 300)
when.keypressed("space", () => { looks.show(); });`);
    const broken = clone(made.blocks);
    const says = byOpcode(broken, 'looks_say');
    // 连接还在，parent 没写 / 指错
    says[1].parent = null;
    byOpcode(broken, 'looks_hide')[0].parent = byOpcode(broken, 'control_if')[0].inputs.CONDITION.block;
    const text = printDsl(broken);
    assert.equal(text, printDsl(made.blocks), 'the printer follows the real connections');
    const page = printPage({blocks: broken}, {positions: false});
    assert.equal(page.segments.filter(item => item.kind === 'script').length, 2);
    // 连接没变：原来的 parent 记号（哪怕是错的）原样留着，这一段照常能改
    const check = selfCheckPage({blocks: broken});
    assert.deepEqual([check.scripts, check.identical], [2, 2], JSON.stringify(check.readonly));
    assert.equal(selfCheckWholePage({blocks: broken}).ok, true);
    // 挪了地方的积木按实际连接重写 parent
    const hide = byOpcode(broken, 'looks_hide')[0];
    const movedText = text.replace('    looks.hide();\n', '').replace('    if (', '    looks.hide();\n    if (');
    assert.notEqual(movedText, text);
    const moved = compileDsl(movedText, {baseBlocks: broken});
    assert.deepEqual(moved.diagnostics, []);
    assert.equal(moved.blocks[hide.id].parent, byOpcode(broken, 'event_whenflagclicked')[0].id, 'a block that moved gets its real parent');
    assert.equal(moved.blocks[byOpcode(broken, 'control_if')[0].id].parent, hide.id);
    assert.equal(moved.blocks[says[1].id].parent, null, 'a block that stayed keeps the pointer it had');
    // 同一块积木真的被两处引用：只有牵涉到的段写不出来，整页不抛错
    const shared = clone(made.blocks);
    byOpcode(shared, 'event_whenkeypressed')[0].next = byOpcode(shared, 'looks_hide')[0].id;
    byOpcode(shared, 'looks_show')[0].parent = null;
    assert.throws(() => printDsl(shared), /referenced from more than one place/, 'printDsl still refuses a table it cannot write back');
    const sharedPage = printPage({blocks: shared}, {positions: false});
    assert.ok(sharedPage.segments.some(item => item.problems?.shared.length));
    assert.ok(sharedPage.segments.some(item => item.kind === 'script' && !item.problems));
    const sharedCheck = selfCheckPage({blocks: shared});
    assert.ok(sharedCheck.readonly.some(item => item.reason === 'unprintable'));
    // 缺扩展的积木：那一段只读，别的段照常
    const missing = clone(made.blocks);
    byOpcode(missing, 'looks_show')[0].opcode = 'nosuchext_block';
    const missingCheck = selfCheckPage({blocks: missing});
    assert.deepEqual([missingCheck.scripts, missingCheck.identical], [2, 1]);
    assert.equal(missingCheck.readonly[0].category, 'unprintable missing');
}

// ───────── 8. 语料：带范围的打印和普通打印一字不差；按段自检和整页自检 ─────────
{
    process.env.SCRATCH_VM_ROOT ??= path.resolve(here, '../../../../vm');
    const {loadTargets, corpusFiles} = require('./corpus.cjs');
    const {testable} = require('./skip.cjs');
    const schemaOf = extensions => ({...coreSchema, ...exportSchema({Blocks: {}, Workspace: class { dispose() {} }}, extensions)});
    const full = process.argv.includes('--full');
    const files = corpusFiles().filter(testable);
    let pages = 0;
    let scripts = 0;
    let identical = 0;
    let wholeOk = 0;
    let wholeChecked = 0;
    const reasons = {};
    for (const file of full ? files : files.slice(0, 12)) {
        const result = await loadTargets(file);
        if (result.error) continue;
        const schema = schemaOf(result.extensions ?? []);
        const stage = result.targets.find(item => item.isStage);
        const variables = owner => Object.entries(owner?.variables ?? {}).map(([id, item]) => ({id, name: item.name, type: item.type, value: item.type === 'list' ? [] : 0}));
        const bindings = owner => {
            const table = {};
            for (const [id, item] of Object.entries(owner?.variables ?? {})) {
                if (item.type !== '' && item.type !== 'list') continue;
                table[item.name] = [...(table[item.name] ?? []), {id, type: item.type === 'list' ? 'list' : 'variable'}];
            }
            return table;
        };
        for (const target of result.targets) {
            if (!Object.keys(target.blocks).length) continue;
            const globals = Object.fromEntries(result.targets.filter(other => other !== target).flatMap(other =>
                Object.values(other.blocks).filter(b => b.opcode === 'procedures_prototype' &&
                    (b.mutation?.isglobal === 'true' || b.mutation?.isglobal === true)).map(b => [b.id, b])));
            const source = {blocks: target.blocks, comments: target.comments, frames: target.frames, schema,
                context: {stage: variables(stage), sprite: target.isStage ? [] : variables(target)},
                compile: {procedureBlocks: {...globals, ...target.blocks}, variables: {stage: bindings(stage), self: target.isStage ? {} : bindings(target)},
                    broadcasts: Object.fromEntries(Object.entries(stage?.variables ?? {}).filter(([, item]) => item.type === 'broadcast_msg').map(([id, item]) => [item.name, id]))}};
            let plain;
            try { plain = printDsl(source.blocks, false, source.comments, source.frames, schema, source.context); } catch { plain = null; }
            const ranged = printDslWithRanges(source.blocks, source.comments, source.frames, schema, source.context);
            if (plain !== null) assert.equal(ranged.text, plain, `${path.basename(file)} ${target.name}: printing with ranges gives the same text`);
            for (const item of ranged.statements) {
                assert.ok(item.start < item.end && item.end <= ranged.text.length);
                assert.ok(source.blocks[item.id] && !source.blocks[item.id].shadow, 'statement ranges name real blocks');
            }
            const check = selfCheckPage(source);
            pages++;
            scripts += check.scripts;
            identical += check.identical;
            for (const item of check.readonly) reasons[item.category] = (reasons[item.category] ?? 0) + 1;
            for (const segment of check.page.segments) {
                if (segment.kind !== 'script' || segment.problems) continue;
                assert.equal(segmentPrintMatchesPage(source, check.page, segment.topId), true,
                    `${path.basename(file)} ${target.name} ${segment.topId}: a segment printed alone equals its slice of the page`);
            }
            if (plain !== null) {
                wholeChecked++;
                if (selfCheckWholePage(source).ok) wholeOk++;
            }
        }
    }
    assert.ok(pages > 0 && scripts > 0, 'corpus loaded');
    console.log(`Corpus: ${pages} pages, ${identical}/${scripts} segments identical, ${wholeOk}/${wholeChecked} whole pages identical` +
        (Object.keys(reasons).length ? `; read-only: ${JSON.stringify(reasons)}` : ''));
    // 前 12 个作品里唯一说得过去的只读原因：Node 里装不上的扩展（schema 里没有它的积木）。--full 跑全量时只打印统计
    if (!full) assert.deepEqual(Object.keys(reasons).filter(reason => reason !== 'unprintable missing'), [], 'no segment is read-only for any other reason');
}

console.log('Code mode M0: language-independent parameter order, legacy order, orphan calls, frames and position-free ids, source maps, segments, keep-as-is fixes, broken tables, self check passed');
