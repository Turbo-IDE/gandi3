import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const bundle = async file => {
    const {outputFiles} = await build({entryPoints: [path.resolve(here, file)], bundle: true,
        platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
        plugins: [{name: 'browser-render-stub', setup(build) {
            build.onResolve({filter: /sound2\/audio\/render$/}, () => ({path: 'sound2-render', external: true}));
        }}]});
    return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
};
const {vmProjectSources, createVmResource, validateSvg, takeScoreLevels} = await bundle('../vmProject.ts');
const {VirtualFiles} = await bundle('../virtualFiles.ts');
const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
const vm = makeVM();
await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
const testCodec = {
    png: async () => ({width: 1, height: 1, data: Uint8ClampedArray.of(255, 0, 0, 255)}),
    audio: async () => ({length: 8, sampleRate: 44100}),
    score: async () => ({length: 4, sampleRate: 44100, numberOfChannels: 1,
        getChannelData: () => new Float32Array(4)})
};
const files = new VirtualFiles(() => vmProjectSources(vm, {codec: testCodec}));
try {
    assert.throws(() => validateSvg('<svg><script>alert(1)</script></svg>'), error => error.code === 'E_MEDIA');
    assert.throws(() => validateSvg('<svg><image href="https://example.com/a.png"/></svg>'),
        error => error.code === 'E_MEDIA');
    const list = await files.list();
    const svg = list.find(item => item.kind === 'svg');
    const audio = list.find(item => item.kind === 'audio' && item.path.endsWith('.wav'));
    assert.ok(svg && audio, 'fixture needs SVG and WAV');
    const vector = await files.read(svg.id);
    const changedSvg = vector.content.replace('<svg', '<svg data-mcp-test="yes"');
    assert.notEqual(changedSvg, vector.content);
    const updatedSvg = await files.write(svg.id, changedSvg, vector.rev);
    assert.equal(updatedSvg.content, changedSvg);
    const creator = new VirtualFiles(() => vmProjectSources(vm), (name, body, commitGuard) => createVmResource(vm, name, body, undefined, undefined, {commitGuard}));
    const createdPath = svg.path.slice(0, svg.path.lastIndexOf('/') + 1) + 'Direct.svg';
    const drawing = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-20 -10 40 20" width="40" height="20"><rect width="40" height="20"/></svg>';
    const createdSvg = await creator.write(createdPath, drawing, null);
    assert.equal(createdSvg.content, drawing);
    // 文件 id 是 costume:<角色 id>:<造型 id>，VM 生成的 id 里可能有冒号：按角色 id 前缀对，不按冒号拆
    const createdCostume = vm.runtime.targets.flatMap(target => (target.getCostumes?.() ?? [])
        .filter(item => createdSvg.id === `costume:${target.id}:${item.id}`))[0];
    assert.deepEqual([createdCostume.rotationCenterX, createdCostume.rotationCenterY], [0, 0]);
    await assert.rejects(creator.write(createdPath, drawing, null), {code: 'E_CREATE'});
    const sound = await files.read(audio.id);
    const wav = Buffer.from(sound.content, 'base64');
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    // Keep the RIFF header; modify one PCM byte to prove the new asset is saved.
    const newWav = Buffer.from(wav);
    newWav[newWav.length - 1] ^= 1;
    const updatedWav = await files.write(audio.id, newWav.toString('base64'), sound.rev);
    assert.deepEqual(Buffer.from(updatedWav.content, 'base64'), newWav);
    const scoreFile = list.find(item => item.kind === 'score' && item.id.split(':').slice(1).join(':') ===
        audio.id.split(':').slice(1).join(':'));
    assert.ok(scoreFile);
    const scoreView = await files.read(scoreFile.id);
    const scoreEnvelope = JSON.parse(scoreView.content);
    scoreEnvelope.score = {bpm: 120, tempoMap: [], meter: [{bar: 0, num: 4, den: 4}],
        key: [{bar: 0, tonic: 0, mode: 'major'}], swing: 0, tracks: [], loop: null};
    const scoreText = JSON.stringify(scoreEnvelope);
    assert.equal((await files.check(scoreFile.id, scoreText)).valid, true);
    assert.equal((await files.check(scoreFile.id, JSON.stringify({...scoreEnvelope, assetId: 'stale'}))).valid, false);
    await files.write(scoreFile.id, scoreText, scoreView.rev);
    await assert.rejects(files.write(scoreFile.id, scoreText, scoreView.rev), {code: 'E_CONFLICT'});
    assert.deepEqual(JSON.parse((await files.read(scoreFile.id)).content).score, scoreEnvelope.score);
    const runaway = structuredClone(scoreEnvelope);
    runaway.score.tracks = [{regions: [{at: 0, length: 100000, repeat: 1, notes: []}]}];
    assert.equal((await files.check(scoreFile.id, JSON.stringify(runaway))).valid, false);
    const scoreCreator = new VirtualFiles(() => vmProjectSources(vm),
        (name, body, commitGuard) => createVmResource(vm, name, body, undefined, testCodec, {commitGuard}));
    const newScorePath = scoreFile.path.slice(0, scoreFile.path.lastIndexOf('/') + 1) + 'Song.score.json';
    const scoreGuide = (await files.read('docs:score')).content;
    const example = JSON.parse(scoreGuide.match(/```json\n([\s\S]*?)\n```/)?.[1]);
    const newScore = await scoreCreator.write(newScorePath, JSON.stringify(example), null);
    assert.equal(newScore.kind, 'score');
    assert.deepEqual(JSON.parse(newScore.content).score, example);

    // 电平：渲染出来多响报给 AI；太轻给建议值；normalize: true 把主推子调到峰值约 0.8（按平方作用）
    // 假渲染器：峰值 0.1 × 主推子²（和真的主推子一样按平方作用）
    const levelCodec = {...testCodec, score: async score => {
        const v = score.master?.volume ?? 1;
        const data = Float32Array.of(0.1 * v * v, -0.05 * v * v, 0, 0);
        return {length: 4, sampleRate: 44100, numberOfChannels: 1, getChannelData: () => data};
    }};
    const levelCreator = new VirtualFiles(() => vmProjectSources(vm, {codec: levelCodec}),
        (name, body, commitGuard) => createVmResource(vm, name, body, undefined, levelCodec, {commitGuard}));
    const quietPath = scoreFile.path.slice(0, scoreFile.path.lastIndexOf('/') + 1) + 'Quiet.score.json';
    const quiet = await levelCreator.write(quietPath, JSON.stringify(example), null);
    const quietLevels = takeScoreLevels(quiet.id);
    assert.equal(quietLevels.peak, 0.1);
    assert.equal(quietLevels.quiet, true);
    assert.equal(quietLevels.suggestedMasterVolume, 2.828, JSON.stringify(quietLevels));
    const boostedPath = scoreFile.path.slice(0, scoreFile.path.lastIndexOf('/') + 1) + 'Boosted.score.json';
    const boosted = await levelCreator.write(boostedPath, JSON.stringify({score: example, normalize: true}), null);
    const boostedLevels = takeScoreLevels(boosted.id);
    assert.deepEqual(boostedLevels.normalized, {from: 1, to: 2.828});
    assert.ok(Math.abs(boostedLevels.peak - 0.8) < 0.01, JSON.stringify(boostedLevels));
    assert.equal(boostedLevels.quiet, undefined);
    // 调过的主推子写进了乐谱：编辑器里再渲染也是这个响度
    assert.equal(JSON.parse(boosted.content).score.master.volume, 2.828);

    // Exercise the real VM's asynchronous canvas/toBlob/FileReader path with a deterministic
    // one-pixel PNG. This checks event completion and the saved asset, not a browser encoder.
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLytQAAAABJRU5ErkJggg==', 'base64');
    globalThis.document = {createElement: () => ({getContext: () => ({putImageData() {}}),
        toBlob: done => queueMicrotask(() => done(new Blob([pngBytes], {type: 'image/png'})))})};
    globalThis.FileReader = class {
        addEventListener(_, listener) { this.listener = listener; }
        async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.listener(); }
    };
    vm.runtime.renderer = {updateBitmapSkin() {}};
    const target = vm.runtime.targets.find(item => item.isOriginal && !item.isStage);
    const costume = target.getCostumes()[0];
    const center = [costume.rotationCenterX, costume.rotationCenterY];
    const resolution = costume.bitmapResolution || 1;
    // The fixture may have an SVG but the bitmap writer identifies the format from the
    // current costume. Temporarily supply a PNG asset for this test, as a real bitmap does.
    costume.dataFormat = 'png';
    costume.asset = vm.runtime.storage.createAsset(vm.runtime.storage.AssetType.ImageBitmap,
        vm.runtime.storage.DataFormat.PNG, pngBytes, null, true);
    const bitmap = (await files.list()).find(item => item.kind === 'png' && item.id.endsWith(costume.id));
    assert.ok(bitmap);
    const updated = await files.write(bitmap.id, pngBytes.toString('base64'), bitmap.rev);
    assert.deepEqual(Buffer.from(updated.content, 'base64'), pngBytes);
    assert.deepEqual([costume.rotationCenterX, costume.rotationCenterY], center);
    assert.equal(costume.bitmapResolution, resolution);

    const archive = await vm.saveProjectSb3('nodebuffer');
    const loaded = makeVM();
    try {
        await loaded.loadProject(archive);
        const reloaded = new VirtualFiles(() => vmProjectSources(loaded));
        assert.equal((await reloaded.read(svg.id)).content, changedSvg);
        assert.equal((await reloaded.read(createdSvg.id)).content, drawing);
        assert.deepEqual(JSON.parse((await reloaded.read(scoreFile.id)).content).score, scoreEnvelope.score);
        assert.deepEqual(JSON.parse((await reloaded.read(newScore.id)).content).score, example);
        assert.deepEqual(Buffer.from((await reloaded.read(bitmap.id)).content, 'base64'), pngBytes);
    } finally { loaded.quit(); }
    console.log('SVG create/update, sound2 score create/update, WAV and PNG writes and SB3 reload passed');
} finally { vm.quit(); }
