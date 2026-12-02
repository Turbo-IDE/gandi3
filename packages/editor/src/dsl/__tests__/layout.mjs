import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.join(here, '../layout.ts'), path.join(here, '../index.ts')],
    outdir: path.join(here, '__bundle__'), bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const load = async file => import(`data:text/javascript;base64,${Buffer.from(file.contents).toString('base64')}`);
const layout = await load(outputFiles.find(file => file.path.endsWith('layout.js')));
const {compileDsl, printDsl} = await load(outputFiles.find(file => file.path.endsWith('index.js')));
const {planArrange, applyArrange, describeScript} = layout;
const core = JSON.parse(fs.readFileSync(path.join(here, '../core-schema.json'), 'utf8'));
const labelOf = opcode => core[opcode]?.text?.zh ?? core[opcode]?.text?.en;

/** 一串脚本的源码：n 句 say，可选 repeat 嵌套。 */
const body = (n, tag) => Array.from({length: n}, (_, i) => `looks.say("${tag} line ${i}");`).join(' ');
const compile = (source, base) => {
    const result = compileDsl(source, base ? {baseBlocks: base.blocks, baseComments: base.comments, baseFrames: base.frames} : {});
    assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
    return result;
};
const rootsOfResult = result => Object.values(result.blocks).filter(block => block.topLevel && !block.shadow);
/** 每串脚本占的矩形（估算尺寸，含附带注释）。 */
const rectsOf = result => {
    const out = {};
    for (const root of rootsOfResult(result)) {
        const info = describeScript(result.blocks, root.id, 0, result.comments, labelOf);
        out[root.id] = {x: root.x, y: root.y, w: info.footprint.w, h: info.footprint.h, info};
    }
    return out;
};
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const assertDisjoint = (rects, label) => {
    const ids = Object.keys(rects);
    for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
            assert.ok(!overlap(rects[ids[i]], rects[ids[j]]), `${label}: ${ids[i]} overlaps ${ids[j]}`);
        }
    }
};
const bounds = rects => {
    const all = Object.values(rects);
    const left = Math.min(...all.map(r => r.x));
    const top = Math.min(...all.map(r => r.y));
    const right = Math.max(...all.map(r => r.x + r.w));
    const bottom = Math.max(...all.map(r => r.y + r.h));
    return {w: right - left, h: bottom - top, aspect: (right - left) / (bottom - top)};
};
const idOfHat = (result, opcode, match) => rootsOfResult(result).find(block => block.opcode === opcode &&
    (!match || match(block, result.blocks))).id;

// ① 15 串全没写位置：不叠、宽高比合理、分成多列
{
    const source = Array.from({length: 15}, (_, i) => i % 3 === 0 ?
        `when.flagclicked(() => { ${body(3 + (i % 5), `s${i}`)} });` :
        i % 3 === 1 ? `when.keypressed("a", () => { control.repeat(10, () => { ${body(2 + (i % 4), `k${i}`)} }); });` :
            `when.thisspriteclicked(() => { ${body(2, `c${i}`)} });`).join('\n');
    const result = compile(source);
    const rects = rectsOf(result);
    assert.equal(Object.keys(rects).length, 15);
    assertDisjoint(rects, 'pile15');
    const b = bounds(rects);
    assert.ok(b.aspect >= 0.8 && b.aspect <= 3, `pile15 aspect ${b.aspect}`);
    const xs = new Set(Object.values(rects).map(r => r.x));
    assert.ok(xs.size >= 3, `pile15 should use several columns, got ${xs.size}`);
    // 绿旗在前（最左一列最上）
    const first = Object.values(rects).sort((a, c) => a.x - c.x || a.y - c.y)[0];
    assert.equal(result.blocks[Object.keys(rects).find(id => rects[id] === first)].opcode, 'event_whenflagclicked');
}

// ② define + 调用 + 广播：调用方在 define 左边、发送方在接收方左边、同组相邻
{
    const source = `const go = broadcast("go");
const hit = broadcast("hit");
when.flagclicked(() => { call["jump %n"](10); event.broadcast(go); ${body(3, 'main')} });
define("jump %n", (n) => { motion.movesteps(n); motion.turnright(15); });
when.broadcastreceived(go, () => { ${body(4, 'recv')} event.broadcast(hit); });
when.broadcastreceived(hit, () => { ${body(2, 'hit')} });
when.keypressed("space", () => { ${body(3, 'lone1')} });
when.thisspriteclicked(() => { ${body(3, 'lone2')} });
when.keypressed("b", () => { ${body(3, 'lone3')} });`;
    const result = compile(source);
    const rects = rectsOf(result);
    if (process.env.DUMP) console.log(Object.values(rects).map(r => [r.x, r.y, r.w, r.h].join(',')).join(' | '));
    assertDisjoint(rects, 'relations');
    const flag = idOfHat(result, 'event_whenflagclicked');
    const define = idOfHat(result, 'procedures_definition');
    const recvGo = idOfHat(result, 'event_whenbroadcastreceived', block => block.fields.BROADCAST_OPTION.value === 'go');
    const recvHit = idOfHat(result, 'event_whenbroadcastreceived', block => block.fields.BROADCAST_OPTION.value === 'hit');
    assert.ok(rects[flag].x + rects[flag].w <= rects[define].x, 'caller left of define');
    assert.ok(rects[flag].x + rects[flag].w <= rects[recvGo].x, 'sender left of receiver');
    assert.ok(rects[recvGo].x + rects[recvGo].w <= rects[recvHit].x, 'chain of broadcasts goes right');
    // 同组相邻：这一组的包围盒里不能有别的脚本
    const group = [flag, define, recvGo, recvHit];
    const box = {x: Math.min(...group.map(id => rects[id].x)), y: Math.min(...group.map(id => rects[id].y)),
        w: 0, h: 0};
    box.w = Math.max(...group.map(id => rects[id].x + rects[id].w)) - box.x;
    box.h = Math.max(...group.map(id => rects[id].y + rects[id].h)) - box.y;
    for (const id of Object.keys(rects)) {
        if (!group.includes(id)) assert.ok(!overlap(box, rects[id]), `outsider ${id} inside the group box`);
    }
    // 平面计划：分了 1 个关系组 + 3 串散件
    const plan = planArrange(result.blocks, result.comments, result.frames, {mode: 'all', labelOf});
    assert.equal(plan.groups, 1);
    assert.equal(plan.loose, 3);
}

// ③ 超长脚本 + 注释：长脚本独占一列，注释在脚本右边且不盖住别的脚本
{
    const long = `/** the long one */\nwhen.flagclicked(() => { ${body(9, 'long')}\n/** halfway */ looks.say("mid"); ${body(8, 'long2')}\n` +
        `/** near the end */ looks.say("late"); ${body(60, 'long3')} });`;
    const others = Array.from({length: 6}, (_, i) =>
        `/** note ${i} */\nwhen.keypressed("${'abcdef'[i]}", () => { ${body(3, `o${i}`)} });`).join('\n');
    const result = compile(`${long}\n${others}\n@note(null, null, 220, 120) comment("standalone");`);
    const rects = rectsOf(result);
    assert.ok(Object.values(result.comments).filter(c => c.blockId).length >= 8, 'attached comments exist');
    assertDisjoint(rects, 'comments');
    const longId = rootsOfResult(result).find(block => block.opcode === 'event_whenflagclicked').id;
    const column = Object.values(rects).filter(r => r.x === rects[longId].x);
    assert.equal(column.length, 1, 'tall script sits alone in its column');
    for (const comment of Object.values(result.comments)) {
        if (comment.blockId) {
            const owner = result.blocks[comment.blockId];
            const root = owner.topLevel ? owner : rootsOfResult(result).find(r => r.id === comment.blockId);
            assert.ok(comment.x !== 0 || comment.y !== 0, 'attached comment got a place');
            void root;
        }
    }
    // 附带注释都在所属脚本右侧（≥ 脚本左边 + 脚本宽）
    for (const id of Object.keys(rects)) {
        for (const c of rects[id].info.comments) {
            const placed = result.comments[c.id];
            assert.equal(placed.x, rects[id].x + c.x);
            assert.ok(placed.x >= rects[id].x + 120);
        }
    }
    const standalone = Object.values(result.comments).find(comment => !comment.blockId);
    assert.ok(standalone.y !== undefined && standalone.x !== undefined);
    // 独立注释在所有脚本上方
    const topOfScripts = Math.min(...Object.values(rects).map(r => r.y));
    assert.ok(standalone.y + standalone.height <= topOfScripts, 'standalone notes sit above the scripts');
}

// ④ 部分手摆：手摆的坐标不变，新脚本落在空位上
{
    const hand = `@at(40, 40) when.flagclicked(() => { ${body(4, 'h1')} });
@at(600, 90) when.keypressed("x", () => { ${body(6, 'h2')} });
@at(300, 700) when.thisspriteclicked(() => { ${body(2, 'h3')} });`;
    const first = compile(hand);
    const printedHand = printDsl(first.blocks, false, first.comments, first.frames);
    const added = `${printedHand}\n${Array.from({length: 9}, (_, i) =>
        `when.keypressed("${'abcdefghi'[i]}", () => { ${body(2 + (i % 3), `n${i}`)} });`).join('\n')}`;
    const result = compile(added, first);
    const rects = rectsOf(result);
    assertDisjoint(rects, 'partial');
    const fixed = rootsOfResult(first).map(block => [block.id, block.x, block.y]);
    for (const [id, x, y] of fixed) {
        assert.equal(result.blocks[id].x, x, 'hand placed x stays');
        assert.equal(result.blocks[id].y, y, 'hand placed y stays');
    }
    assert.equal(rootsOfResult(result).length, 12);
    // 再写一遍（把整页打印出来再编译回去）什么都不变
    const printed = printDsl(result.blocks, false, result.comments, result.frames);
    const again = compile(printed, result);
    const positions = r => JSON.stringify(rootsOfResult(r).map(block => [block.id, block.x, block.y]));
    assert.equal(positions(again), positions(result), 'rewrite is stable');
}

// ⑤ 整页重排幂等：对排好的页面再排一次没有变化
{
    const source = Array.from({length: 12}, (_, i) => i % 2 ?
        `when.keypressed("${'abcdef'[i % 6]}", () => { ${body(2 + (i % 5), `p${i}`)} });` :
        `when.flagclicked(() => { ${body(3 + (i % 4), `q${i}`)} });`).join('\n');
    const result = compile(source);
    const once = planArrange(result.blocks, result.comments, result.frames, {mode: 'all', labelOf});
    applyArrange(result.blocks, result.comments, result.frames, once);
    const twice = planArrange(result.blocks, result.comments, result.frames, {mode: 'all', labelOf});
    assert.equal(twice.moved, 0, 'second arrange moves nothing');
    assertDisjoint(rectsOf(result), 'all-mode');
    // 全都叠在 (0,0) 的旧作品：整页重排之后也不叠
    for (const block of rootsOfResult(result)) { block.x = 0; block.y = 0; }
    const fixedPile = planArrange(result.blocks, result.comments, result.frames, {mode: 'all', labelOf});
    applyArrange(result.blocks, result.comments, result.frames, fixedPile);
    assertDisjoint(rectsOf(result), 'all-mode-from-pile');
    assert.ok(fixedPile.moved >= 11);
}

// ⑥ 框架：新框架里的脚本在框内排开，框按内容撑大
{
    const source = `frame("movement", () => {
${Array.from({length: 4}, (_, i) => `when.keypressed("${'wasd'[i]}", () => { ${body(3, `m${i}`)} });`).join('\n')}
});
when.flagclicked(() => { ${body(3, 'outside')} });`;
    const result = compile(source);
    const rects = rectsOf(result);
    const frame = Object.values(result.frames)[0];
    const members = frame.blocks.map(id => rects[id]);
    assertDisjoint(Object.fromEntries(frame.blocks.map(id => [id, rects[id]])), 'frame members');
    for (const r of members) {
        assert.ok(r.x >= frame.x && r.y >= frame.y && r.x + r.w <= frame.x + frame.width &&
            r.y + r.h <= frame.y + frame.height, 'member inside frame');
    }
    const outside = rootsOfResult(result).find(block => !frame.blocks.includes(block.id));
    assert.ok(!overlap(rects[outside.id], {x: frame.x, y: frame.y, w: frame.width, h: frame.height}),
        'script outside the frame does not overlap it');
}

// ⑦ 显式 @at 永远优先；关掉 autoLayout 回到老行为
{
    const result = compile('@at(7, 9) when.flagclicked(() => { looks.say("a"); });\nwhen.keypressed("a", () => { looks.say("b"); });');
    const roots = rootsOfResult(result);
    assert.deepEqual([roots[0].x, roots[0].y], [7, 9]);
    assert.ok(roots[1].x !== undefined && roots[1].y !== undefined);
    const off = compileDsl('when.flagclicked(() => { looks.say("a"); });', {autoLayout: false});
    assert.equal(rootsOfResult(off)[0].x, undefined);
}

// ⑧ 中间插一串没写 @at 的新脚本：旧脚本坐标不动，新脚本落在空位上（不抢旧根的坐标）
{
    const A = '@at(111, 222) when.flagclicked(() => { looks.say("AAA"); });';
    const B = '@at(900, 50) when.keypressed("a", () => { looks.say("BBB"); });';
    const C = '@at(333, 777) when.flagclicked(() => { looks.say("CCC"); });';
    const first = compile([A, B, C].join('\n'));
    const N = (hat = 'when.flagclicked(() =>') => hat + ' { looks.say("NNN"); looks.say("more"); });';
    const posOf = (result, text) => {
        const root = rootsOfResult(result).find(block => {
            let id = block.next;
            while (id) {
                const next = result.blocks[id];
                const field = Object.values(result.blocks[next.inputs.MESSAGE?.shadow]?.fields ?? {})[0];
                if (field?.value === text) return true;
                id = next.next;
            }
            return false;
        });
        return [root.x, root.y];
    };
    const variants = {
        middle: [A, N(), B, C], front: [N(), A, B, C], keyHat: [A, N('when.keypressed("z", () =>'), B, C],
        deletedPrevious: [N(), B, C]
    };
    for (const [name, parts] of Object.entries(variants)) {
        const result = compile(parts.join('\n'), first);
        const seen = new Set();
        const expected = {AAA: [111, 222], BBB: [900, 50], CCC: [333, 777]};
        for (const tag of ['AAA', 'BBB', 'CCC', 'NNN']) {
            if (tag !== 'NNN' && !parts.some(part => part.includes(tag))) continue;
            const at = posOf(result, tag);
            if (expected[tag]) assert.deepEqual(at, expected[tag], name + ': ' + tag + ' keeps its @at');
            assert.ok(!seen.has(at.join()), name + ': ' + tag + ' does not sit on another script');
            seen.add(at.join());
        }
        assertDisjoint(rectsOf(result), name);
    }
    // 没写 @at、顺序互换的整页改写：不比原来更糟（脚本都还在，互不叠住）
    const plain = [ 'when.flagclicked(() => { looks.say("P1"); });', 'when.flagclicked(() => { looks.say("P2"); });' ];
    const base = compile(plain.join('\n'));
    const swapped = compile([plain[1], plain[0]].join('\n'), base);
    assert.equal(new Set(rootsOfResult(swapped).map(block => block.x + ',' + block.y)).size, 2);
}

// ⑨ 显式 @at(0, 0) 的三串、显式 @note(0, 0, …) 不被「丢位置」判据挪走；没写位置的继承叠影才排开
{
    const three = [1, 2, 3].map(i => '@at(0, 0) when.keypressed("' + 'abc'[i - 1] + '", () => { looks.say("t' + i + '"); });').join('\n');
    const result = compile(three + '\n@note(0, 0, 200, 100) comment("pinned");');
    assert.deepEqual(rootsOfResult(result).map(block => [block.x, block.y]), [[0, 0], [0, 0], [0, 0]]);
    const note = Object.values(result.comments).find(comment => !comment.blockId);
    assert.deepEqual([note.x, note.y], [0, 0]);
    // 继承来的叠影：旧作品里两串同坐标、新源码都没写 @at，排开
    const old = compile(three.replace(/@at\(0, 0\) /g, ''), {blocks: {}, comments: {}, frames: {}});
    const stacked = compileDsl(three.replace(/@at\(0, 0\) /g, ''), {autoLayout: false});
    const redone = compile(three.replace(/@at\(0, 0\) /g, ''), {blocks: {...stacked.blocks}, comments: {}, frames: {}});
    assert.equal(new Set(rootsOfResult(redone).map(block => block.x + ',' + block.y)).size, 3);
    void old;
}

// ⑩ procedures_call 的宽度估算要看实参（长实参不再低估）
{
    const source = 'define("do something quite long %n and also %s then more words", (a, b) => { looks.say(b); });\n' +
        '@at(0, 0) when.flagclicked(() => { call["do something quite long %n and also %s then more words"](10, ' +
        '"a long argument string that really is quite long and keeps going on and on"); });\n' +
        '@at(0, 0) when.keypressed("b", () => { call["do something quite long %n and also %s then more words"](10, "x"); });';
    const result = compile(source);
    const flag = rootsOfResult(result).find(block => block.opcode === 'event_whenflagclicked');
    const key = rootsOfResult(result).find(block => block.opcode === 'event_whenkeypressed');
    const wide = describeScript(result.blocks, flag.id, 0, result.comments, labelOf).w;
    const narrow = describeScript(result.blocks, key.id, 0, result.comments, labelOf).w;
    assert.ok(wide > narrow + 200, 'long argument widens the estimate: ' + wide + ' vs ' + narrow);
}

console.log('layout tests passed');
