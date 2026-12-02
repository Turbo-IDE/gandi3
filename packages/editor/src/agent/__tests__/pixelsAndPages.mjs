// 像素画文件（.pixels.txt）和积木页的增删改挪（含文件夹），接在真 VM 上
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const entry = path.join(here, '__entry_pixels.ts');
fs.writeFileSync(entry, [
    `export {vmProjectSources, createVmResource} from '../vmProject';`,
    `export {VirtualFiles} from '../virtualFiles';`,
    `export {applyPatch} from '../applyPatch';`,
    `export {toPixelText, parsePixelText, encodePng, MAX_COLOURS, toStored, fromStored} from '../pixels';`,
    `export {installGandiAssetTypes} from '@/vm/gandiAssets';`
].join('\n'));
let mod;
try {
    const {outputFiles} = await build({entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false,
        logLevel: 'silent', alias: {'@': path.resolve(root, 'src')}, define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'},
        plugins: [{name: 'stub', setup(b) {
            b.onResolve({filter: /sound2\/audio\/render$/}, () => ({path: 'sound2-render', external: true}));
        }}]});
    mod = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
} finally {
    fs.rmSync(entry, {force: true});
}
const {vmProjectSources, createVmResource, VirtualFiles, applyPatch, toPixelText, parsePixelText, encodePng, MAX_COLOURS,
    installGandiAssetTypes} = mod;

/** 真解码 PNG（只认 8 位 RGBA、无过滤：我们自己写出来的那种，以及 VM 里存的） */
const decodePng = bytes => {
    const buf = Buffer.from(bytes);
    let at = 8;
    let width = 0, height = 0;
    const idat = [];
    while (at < buf.length) {
        const len = buf.readUInt32BE(at);
        const type = buf.toString('latin1', at + 4, at + 8);
        const body = buf.subarray(at + 8, at + 8 + len);
        if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); }
        if (type === 'IDAT') idat.push(body);
        at += 12 + len;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        assert.equal(raw[y * (width * 4 + 1)], 0, 'test decoder only handles filter 0');
        data.set(raw.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)), y * width * 4);
    }
    return {width, height, data};
};
const codec = {png: async bytes => decodePng(bytes), audio: async () => ({length: 8, sampleRate: 44100})};

// ---------- 纯函数：往返、报错 ----------
{
    const art = ['palette:', '  K = #1d1428', '  R = #e0412f', '  a = #ff000080', '---', '.KK.', 'KRRK', 'KaaK', '.KK.'].join('\n');
    const {image, meta} = parsePixelText(art);
    assert.deepEqual([image.width, image.height], [4, 4]);
    assert.deepEqual([...image.data.subarray(4 * 5, 4 * 5 + 4)], [0xe0, 0x41, 0x2f, 255]);
    assert.deepEqual([...image.data.subarray(4 * 9, 4 * 9 + 4)], [255, 0, 0, 0x80]);
    assert.equal(meta.rotationCenter, undefined);
    const back = decodePng(encodePng(image));
    assert.deepEqual([...back.data], [...image.data], 'PNG round trip is lossless');
    const text = toPixelText(image, {rotationCenter: [2, 4], scale: 2}).text;
    assert.deepEqual([...parsePixelText(text).image.data], [...image.data], 'text round trip is lossless');
    assert.deepEqual(parsePixelText(text).meta.rotationCenter, [2, 4]);
    assert.equal(parsePixelText(text).meta.scale, 2);
    assert.throws(() => parsePixelText('palette:\n K = #000\n---\nKK\nK'), /line 5: row has 1 pixels, expected 2/);
    assert.throws(() => parsePixelText('palette:\n K = #000\n---\nKZ'), /"Z" is not in the palette/);
    assert.throws(() => parsePixelText('palette:\n K = red\n---\nK'), /bad colour red/);
    // 颜色太多：不出字符画
    const many = {width: MAX_COLOURS + 1, height: 1, data: new Uint8ClampedArray((MAX_COLOURS + 1) * 4)};
    for (let i = 0; i <= MAX_COLOURS; i++) many.data.set([i, 0, 0, 255], i * 4);
    assert.equal(toPixelText(many).text, null);
}

// 放大存储：scale 2 → 每格 4×4 像素；读回按块还原
{
    const {toStored, fromStored} = mod;
    const {image} = parsePixelText('palette:\n K = #000000\n---\n.K\nK.');
    const stored = toStored(image, 2, [1, 2]);
    assert.deepEqual([stored.image.width, stored.resolution, ...stored.rotationCenter], [8, 2, 4, 8]);
    const back = fromStored(stored.image, 2, stored.rotationCenter);
    assert.deepEqual([back.image.width, back.scale, ...back.rotationCenter], [2, 2, 1, 2]);
    assert.deepEqual([...back.image.data], [...image.data]);
}

// ---------- 真 VM ----------
const require = createRequire(import.meta.url);
const vm = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'))();
vm.runtime.gandi.supportedAssetTypes = installGandiAssetTypes(vm.runtime.storage);
await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
const sprite = vm.runtime.targets.find(t => !t.isStage && t.isOriginal);
const files = new VirtualFiles(() => vmProjectSources(vm, {codec}), (p, c, commitGuard) => createVmResource(vm, p, c, undefined, codec, {commitGuard}));
const spriteDir = (await files.list()).find(f => f.kind === 'sprite' && f.id === `sprite:${sprite.id}`).path.replace(/sprite\.json$/, '');

// 新建像素画造型、读回、打补丁改一格
{
    const art = ['# rotation center 2,4', 'palette:', '  K = #1d1428', '  R = #e0412f', '---', '.KK.', 'KRRK', 'KRRK', '.KK.'].join('\n');
    await files.write(`${spriteDir}造型/mario.pixels.txt`, art, null);
    const costume = sprite.getCostumes().find(c => c.name === 'mario');
    assert.ok(costume, 'costume added');
    assert.equal(costume.dataFormat, 'png');
    // 存成分辨率 2：4×4 格 → 8×8 像素，旋转中心 ×2
    assert.deepEqual([costume.bitmapResolution, costume.rotationCenterX, costume.rotationCenterY], [2, 4, 8]);
    const file = (await files.list()).find(f => f.kind === 'pixels' && f.id === `pixels:${sprite.id}:${costume.id}`);
    const read = await files.read(file.id);
    assert.match(read.content, /^# 4×4 pixels; scale 1; rotation center 2,4/);
    // 读回来的还是 1 倍的格子（写回之后存成 2×，这里验读法两头一致）
    assert.ok(read.content.includes('\n---\n.KK.\nKRRK\nKRRK\n.KK.\n'), read.content);
    // 同一张造型还有 .png
    assert.ok((await files.list()).some(f => f.kind === 'png' && f.id === `costume:${sprite.id}:${costume.id}`));
    // 补丁：把中间一行改成白色（新加一种颜色）
    await applyPatch(files, ['*** Begin Patch', `*** Update File: ${file.path}`, '@@', '   R = #e0412f',
        '+  W = #ffffff', '@@', ' KRRK', '-KRRK', '+KWWK', '*** End Patch'].join('\n'));
    // 写回按 VM 的存法放大成 2×（分辨率 2）；按 1 倍的格子比
    assert.equal(costume.bitmapResolution, 2);
    const stored = decodePng(costume.asset.data);
    assert.deepEqual([stored.width, stored.height], [8, 8]);
    const after = {width: 4, height: 4, data: new Uint8ClampedArray(64)};
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) after.data.set(stored.data.subarray((y * 2 * 8 + x * 2) * 4, (y * 2 * 8 + x * 2) * 4 + 4), (y * 4 + x) * 4);
    assert.deepEqual([costume.rotationCenterX, costume.rotationCenterY], [4, 8]);
    assert.deepEqual([...after.data.subarray((2 * 4 + 1) * 4, (2 * 4 + 1) * 4 + 4)], [255, 255, 255, 255]);
    assert.deepEqual([...after.data.subarray((1 * 4 + 1) * 4, (1 * 4 + 1) * 4 + 4)], [0xe0, 0x41, 0x2f, 255]);
    // 写坏的字符画：报具体行，作品不变
    const now = await files.read(file.id);
    // 写进去的字符在读回来时保持不变（白色仍是 W）
    assert.ok(now.content.includes('  W = #ffffff') && now.content.includes('\nKWWK\n'), now.content);
    const lastRow = now.content.trimEnd().split('\n').at(-2);
    await assert.rejects(files.write(file.id, now.content.replace(`\n${lastRow}\n`, `\n${lastRow.slice(1)}\n`), now.rev), {code: 'E_PIXELS'});
    await assert.rejects(files.write(`${spriteDir}造型/3.pixels.txt`, art, null), {code: 'E_CREATE'});
}

// ---------- 积木页：新建（带文件夹）、改名、挪文件夹、删页、删文件夹 ----------
{
    const pageList = async () => (await files.list()).filter(f => f.kind === 'blocks' && f.id.startsWith(`blocks:${sprite.id}:`))
        .map(f => f.path.slice(spriteDir.length)).sort();
    const before = await pageList();
    assert.equal(before.length, 1);
    await files.write(`${spriteDir}ai/巡逻.js`, '@at(0, 0)\nwhen.flagclicked(() => { looks.say("patrol"); });', null);
    await files.write(`${spriteDir}战斗.js`, '', null);
    assert.deepEqual(await pageList(), [...before, 'ai/巡逻.js', '战斗.js'].sort());
    assert.ok((await files.list()).some(f => f.kind === 'folder' && f.path === `${spriteDir}ai/`), 'folder listed');
    const patrol = (await files.list()).find(f => f.path === `${spriteDir}ai/巡逻.js`);
    const blockIds = Object.keys(sprite.blocks._blocks).sort();
    // 改名 + 挪进新文件夹：积木 id 不变
    await applyPatch(files, ['*** Begin Patch', `*** Update File: ${patrol.path}`, `*** Move to: ${spriteDir}enemy/walk.js`, '*** End Patch'].join('\n'));
    assert.deepEqual(Object.keys(sprite.blocks._blocks).sort(), blockIds, 'moving a page keeps block ids');
    assert.ok((await pageList()).includes('enemy/walk.js'));
    assert.ok(!(await pageList()).includes('ai/巡逻.js'));
    assert.match((await files.read(`${spriteDir}enemy/walk.js`)).content, /looks\.say\("patrol"\)/);
    // 空文件夹也能建
    await files.write(`${spriteDir}空文件夹/`, '', null);
    assert.ok(sprite.codeFiles.folders.includes('空文件夹'));
    // 挪整个文件夹
    const folder = (await files.list()).find(f => f.kind === 'folder' && f.path === `${spriteDir}enemy/`);
    const folderRev = (await files.read(folder.id)).rev;
    const metadataBefore = JSON.stringify(sprite.codeFiles);
    await assert.rejects(files.move(folder.id, `${spriteDir}enemy/nested/`, folderRev), {code: 'E_MOVE'});
    assert.equal(JSON.stringify(sprite.codeFiles), metadataBefore, 'rejected folder move leaves metadata unchanged');
    await files.move(folder.id, `${spriteDir}monsters/`, folderRev);
    assert.ok((await pageList()).includes('monsters/walk.js'));
    // 删页：连脚本一起删
    const walk = await files.read(`${spriteDir}monsters/walk.js`);
    await applyPatch(files, `*** Begin Patch\n*** Delete File: ${walk.path}\n*** End Patch`);
    assert.ok(blockIds.length > 0, 'patrol page had blocks before deletion');
    for (const id of blockIds) assert.ok(!sprite.blocks._blocks[id], `deleted page block ${id} must be removed`);
    assert.ok(!(await pageList()).includes('monsters/walk.js'));
    // 角色自己那页不能删、不能挪
    const main = (await files.list()).find(f => f.kind === 'blocks' && f.path === `${spriteDir}${before[0]}`);
    await assert.rejects(files.remove(main.id, (await files.read(main.id)).rev), {code: 'E_READ_ONLY'});
    // 删文件夹
    const empty = (await files.list()).find(f => f.kind === 'folder' && f.path === `${spriteDir}空文件夹/`);
    await files.remove(empty.id, (await files.read(empty.id)).rev);
    assert.ok(!sprite.codeFiles.folders.includes('空文件夹'));
}
// Independent page revisions remain usable across other page commits; hidden state is still protected.
{
    const a = await files.write(`${spriteDir}isolation/a.js`, 'when.flagclicked(() => { looks.say("a"); });', null);
    const b = await files.write(`${spriteDir}isolation/b.js`, 'when.flagclicked(() => { looks.say("b"); });', null);
    const readA = await files.read(a.id), readB = await files.read(b.id);
    await files.write(a.id, readA.content.replace('"a"', '"a2"'), readA.rev);
    assert.equal((await files.read(b.id)).rev, readB.rev, 'Unrelated page graph/metadata does not invalidate B');
    await files.write(b.id, readB.content.replace('"b"', '"b2"'), readB.rev);
    const hiddenBefore = await files.read(b.id);
    const rawPageId = b.id.slice(`blocks:${sprite.id}:`.length);
    const own = Object.values(sprite.blocks._blocks).find(block => sprite.codeFiles.assign[block.id] === rawPageId);
    assert.ok(own);
    own.agentHiddenState = {shadowValue: 'human'};
    await assert.rejects(files.write(b.id, hiddenBefore.content, hiddenBefore.rev), {code: 'E_CONFLICT'});
    const freshA = await files.read(a.id), freshB = await files.read(b.id);
    await applyPatch(files, ['*** Begin Patch', `*** Update File: ${freshA.path}`,
        'when.flagclicked(() => { looks.say("batch-a"); });', `*** Update File: ${freshB.path}`,
        'when.flagclicked(() => { looks.say("batch-b"); });', '*** End Patch'].join('\n'),
    {baseRevs: {[freshA.path]: freshA.rev, [freshB.path]: freshB.rev}});
    // Reentrant human edit after first publication must not be attributed to the AI receipt.
    let committed = false, publications = 0;
    const humanEdit = () => {
        assert.equal(committed, true, 'Receipt precedes every folder-removal event');
        assert.equal(sprite.codeFiles.files.some(file => file.path.startsWith('isolation/')), false,
            'Every child is removed before any publication');
        publications++;
    };
    vm.runtime.on('PROJECT_CHANGED', humanEdit);
    try {
        const observed = new VirtualFiles(() => vmProjectSources(vm, {codec, codeFilesChanged: humanEdit}));
        const folder = await observed.read(`${spriteDir}isolation/`);
        await observed.remove(folder.id, folder.rev, {onCommitted: () => {committed = true;}});
        assert.ok(publications > 0);
    } finally {vm.runtime.off('PROJECT_CHANGED', humanEdit);}
}
// 积木页里写的注释要是 VM 的 Comment 实例：工作区装页、存 sb3 都调它的 toXML
{
    const page = (await files.list()).find(f => f.kind === 'blocks' && f.id.startsWith(`blocks:${sprite.id}:`));
    const current = await files.read(page.id);
    const dslExample = 'when.flagclicked(() => { motion.movesteps(10); });';
    const comment = `/** Notes about this script\n * \`\`\`gandi-dsl Move\n * ${dslExample}\n * \`\`\`\n */`;
    await files.write(page.id, `${comment}\n@at(0, 0)\nwhen.flagclicked(() => { looks.say("x"); });`, current.rev);
    const notes = Object.values(sprite.comments);
    assert.ok(notes.length >= 1);
    assert.ok(notes.some(note => /^```gandi-dsl Move$/m.test(note.text) &&
        note.text.includes(`${dslExample}\n\`\`\``)),
    `VM comment must contain a parseable DSL fence: ${JSON.stringify(notes.map(note => note.text))}`);
    const saved = (await files.read(page.id)).content;
    assert.ok(saved.includes('gandi-dsl Move') && saved.includes(dslExample),
        'round-trip source must retain the comment DSL example');
    for (const note of notes) assert.equal(typeof note.toXML, 'function', 'comment is a VM Comment');
    const top = Object.values(sprite.blocks._blocks).find(b => b.topLevel && b.opcode === 'event_whenflagclicked');
    assert.match(sprite.blocks.blockToXML(top.id, sprite.comments), /<comment/);
}
console.log('Pixel-art costumes (read, patch, create, limits) and block pages (create, move, folders, delete) passed');
process.exit(0);
