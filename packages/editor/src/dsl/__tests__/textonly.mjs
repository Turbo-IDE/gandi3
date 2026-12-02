// 只靠文字的往返：积木 → DSL → 积木（不给原积木表当底） → DSL。
//
// 约定（按设计取舍）：
//  - 不考虑 sb2（旧格式不兼容），只测 sb3 / sprite3；
//  - 被真积木盖住的输入框：文字里不写，编回来一律是该输入的默认影子（种类和值都取默认）；
//    改已有积木时沿用原来的种类，那一条由 roundtrip.mjs（带底）检查；
//  - 除此之外，结构必须一模一样（id 不比，按遍历顺序比）；再打印一次，文字必须一字不差。
//
//   node src/dsl/__tests__/textonly.mjs            只报数
//   node src/dsl/__tests__/textonly.mjs --show=5   每类列几个例子
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.join(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printDsl, exportSchema} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const coreSchema = JSON.parse((await import('node:fs')).readFileSync(path.join(here, '../core-schema.json'), 'utf8'));
/*
 * 这个作品的 schema：核心积木（随包的 core-schema.json，Node 里没有 Blockly）+ 作品里装上的扩展。
 * 扩展那部分和编辑器里走同一段代码（exportSchema 的扩展分支）；Blockly 那部分给一个空的替身。
 */
const emptyBlockly = {Blocks: {}, Workspace: class { dispose() {} }};
const schemaOf = extensions => ({...coreSchema, ...exportSchema(emptyBlockly, extensions)});
const require = createRequire(import.meta.url);
process.env.SCRATCH_VM_ROOT ??= path.resolve(here, '../../../../vm');
const {loadTargets, corpusFiles} = require('./corpus.cjs');
// --style=js|blocks：按哪种风格打印（默认用打印器的默认风格）
const style = process.argv.find(a => a.startsWith('--style='))?.slice(8);
const SHOW = Number(process.argv.find(a => a.startsWith('--show='))?.slice(7) ?? 0);
const ONLY = process.argv.find(a => a.startsWith('--file='))?.slice(7);

/** 与 id 无关的规范形。被盖住的影子：只保留种类，值不比。 */
const canon = (blocks, comments = {}) => {
    const seen = new Map();
    const tops = Object.values(blocks).filter(b => b.topLevel && !b.shadow)
        .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0) || a.opcode.localeCompare(b.opcode));
    const walk = (id, covered = false) => {
        if (!id || !blocks[id]) return null;
        if (seen.has(id)) return `#${seen.get(id)}`;
        seen.set(id, seen.size);
        const b = blocks[id];
        const out = {op: b.opcode, shadow: !!b.shadow};
        if (b.topLevel) Object.assign(out, {x: b.x, y: b.y});
        if (!covered) {
            out.fields = Object.fromEntries(Object.entries(b.fields).sort().map(([k, f]) => [k, String(f.value)]));
        }
        // 自制积木参数的输入名是参数 id（只靠文字编会重新生成）：换成第几个参数再比
        const argumentIds = /^procedures_(prototype|call|call_with_return)$/.test(b.opcode) ?
            JSON.parse(b.mutation?.argumentids || '[]') : [];
        const inputName = k => {
            const index = argumentIds.indexOf(k.replace(/^SUBSTACK/, ''));
            return index < 0 ? k : `${k.startsWith('SUBSTACK') && !argumentIds.includes(k) ? 'SUBSTACK' : ''}#arg${index}`;
        };
        out.inputs = Object.fromEntries(Object.entries(b.inputs).map(([k, i]) => [inputName(k), i]).sort().map(([k, i]) => [k, {
            block: walk(i.block),
            // 被盖住的影子：只记有没有；种类和值都取该输入的默认，不比（改已有积木时沿用原种类，由 roundtrip.mjs 查）
            shadow: i.shadow === i.block ? '=' : i.shadow && blocks[i.shadow] ? 'covered' : null
        }]));
        if (b.mutation) {
            // isglobal / isreporter / targetid 记成 "false"、"null" 和没记是一回事（VM 都当否 / 当空）；文字里只写 @global / @reporter
            const falsy = (k, v) => ['isglobal', 'isreporter', 'targetid'].includes(k) && ['false', 'null'].includes(String(v)) ||
                // Gandi 积木库在原型上顺手记的 type="procedures_prototype"：VM 和积木库都不读它
                k === 'type' && v === 'procedures_prototype';
            out.mutation = Object.fromEntries(Object.entries(b.mutation)
                .filter(([k, v]) => k !== 'argumentids' && !falsy(k, v)).sort().map(([k, v]) => [k, String(v)]));
            // 老 Gandi 作品只记 isreporter、不记 returntype；新写的定义照编辑器两个都记。只靠文字分不出，按同义算
            if (/^procedures_(prototype|call|call_with_return)$/.test(b.opcode) &&
                out.mutation.returntype === undefined && out.mutation.isreporter === 'true') {
                out.mutation.returntype = 'string';
                out.mutation = Object.fromEntries(Object.entries(out.mutation).sort());
            }
        }
        // 注释文字也要一字不差（首尾空白、`*/`、空串……）
        if (b.comment) out.comment = comments[String(b.comment)]?.text ?? true;
        out.next = walk(b.next);
        return out;
    };
    return tops.map(t => walk(t.id));
};

/** 第一处不同（给人看） */
const firstDiff = (a, b, at = '') => {
    if (JSON.stringify(a) === JSON.stringify(b)) return null;
    if (a && b && typeof a === 'object' && typeof b === 'object') {
        for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
            const d = firstDiff(a[k], b[k], `${at}.${k}`);
            if (d) return d;
        }
    }
    return {at, was: JSON.stringify(a)?.slice(0, 160), now: JSON.stringify(b)?.slice(0, 160)};
};

const {SKIP} = require('./skip.cjs');

const buckets = new Map();
const note = (kind, item) => {
    if (!buckets.has(kind)) buckets.set(kind, []);
    buckets.get(kind).push(item);
};
let targets = 0, ok = 0, unprintable = 0, skipped = 0;
for (const file of corpusFiles().filter(f => !/\.sb2$/i.test(f) && (!ONLY || f.includes(ONLY)))) {
    if (SKIP[path.basename(file)] && !ONLY) {
        skipped++;
        continue;
    }
    const r = await loadTargets(file);
    if (r.error) continue;
    const schema = schemaOf(r.extensions ?? []);
    const stage = r.targets.find(t => t.isStage);
    const vars = owner => Object.entries(owner?.variables ?? {}).map(([id, v]) =>
        ({id, name: v.name, type: v.type, value: v.type === 'list' ? [] : 0}));
    for (const t of r.targets) {
        targets++;
        const where = `${path.basename(file)} / ${t.name}`;
        const ctx = {stage: vars(stage), sprite: t.isStage ? [] : vars(t)};
        let text;
        try {
            text = printDsl(t.blocks, false, t.comments, t.frames, schema, ctx, {style});
        } catch (e) {
            // schema 里没有的积木（扩展在 Node 里装不上，例如引擎扩展、网址扩展）：按设计报错，不算往返差异
            if (e.name === 'DslPrintError') {
                unprintable++;
                note(`print refused: ${e.missing.map(m => m.extension).filter((v, i, a) => a.indexOf(v) === i).join(', ') || 'shared blocks'}`, {where});
            } else note('print threw', {where, e: String(e).slice(0, 200)});
            continue;
        }
        // 别的角色里的全局自制积木也能调用（和编辑器里 procedureContext 一样）
        const globals = Object.fromEntries(r.targets.filter(other => other !== t).flatMap(other =>
            Object.values(other.blocks).filter(b => b.opcode === 'procedures_prototype' &&
                (b.mutation?.isglobal === 'true' || b.mutation?.isglobal === true)).map(b => [b.id, b])));
        let n = 0;
        const back = compileDsl(text, {schema, procedureBlocks: globals, idFactory: () => `n${n++}`});
        if (back.diagnostics.length) {
            const d = back.diagnostics[0];
            note(`compile: ${d.code}`, {where, line: d.line, msg: d.message.slice(0, 140),
                src: text.split('\n')[d.line - 1]?.trim().slice(0, 160)});
            continue;
        }
        // 打印出来的文字里不能有被丢掉的注释（打印器自己写的注释，解析必须全部认回去）
        const lost = back.warnings.find(w => w.code === 'W_COMMENT_DROPPED');
        if (lost) {
            note('comment dropped', {where, line: lost.line, src: text.split('\n')[lost.line - 1]?.trim().slice(0, 160)});
            continue;
        }
        // 只靠文字编出来的变量、广播是新 id：第二次打印按编出来的这些声明（同名、同初值）
        const made = scope => back.createdVariables.filter(v => v.scope === scope)
            .map(v => ({id: v.id, name: v.name, type: v.type, value: v.value}));
        const casts = Object.entries(back.createdBroadcasts).map(([name, id]) => ({id, name, type: 'broadcast_msg', value: 0}));
        const again = printDsl(back.blocks, false, back.comments ?? {}, back.frames ?? {}, schema,
            {stage: [...made('stage'), ...casts], sprite: made('sprite')}, {style});
        const d = firstDiff(canon(t.blocks, t.comments), canon(back.blocks, back.comments));
        let bad = false;
        if (d) {
            bad = true;
            note('structure', {where, ...d});
        }
        if (again !== text) {
            bad = true;
            const a = text.split('\n'), b = again.split('\n');
            const i = a.findIndex((line, k) => line !== b[k]);
            note('text changed', {where, line: i + 1, was: a[i]?.trim().slice(0, 160), now: b[i]?.trim().slice(0, 160)});
        }
        if (!bad) ok++;
    }
}
console.log(`text-only round trip (sb3/sprite3): ${ok}/${targets - unprintable} printable targets identical`);
console.log(`  (${unprintable} targets refused to print: they use blocks not in the schema; ${skipped} files skipped, see SKIP)`);
for (const [kind, list] of [...buckets].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`  ${list.length.toString().padStart(4)}  ${kind}`);
    for (const item of list.slice(0, SHOW)) console.log(`        ${JSON.stringify(item)}`);
}
// 装上的扩展（音乐、视频侦测）留着计时器，进程不会自己退出
process.exit(ok !== targets - unprintable ? 1 : 0);
