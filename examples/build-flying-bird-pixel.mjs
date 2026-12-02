// Rebuild art and sound from flying-bird-mcp.sb3; leave the source intact.
// Run from the repository root: node examples/build-flying-bird-pixel.mjs
import {createRequire} from 'node:module';
import {readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {gzipSync, deflateSync} from 'node:zlib';

const require = createRequire(import.meta.url);
const JSZip = require(require.resolve('jszip', {
    paths: [resolve('packages/vm')]
}));
const zip = await JSZip.loadAsync(await readFile(resolve('examples/flying-bird-mcp.sb3')));
const project = JSON.parse(await zip.file('project.json').async('string'));
const [stage, bird, pipe] = project.targets;
if (stage.name !== 'Stage' || bird.name !== '小鸟' || pipe.name !== '管道') {
    throw new Error('Unexpected source project');
}
const md5 = data => createHash('md5').update(data).digest('hex');
const crcTable = Array.from({length: 256}, (_, i) => {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
function pngChunk(name, data) {
    const head = Buffer.alloc(8), crc = Buffer.alloc(4);
    head.writeUInt32BE(data.length); head.write(name, 4);
    let c = 0xffffffff;
    for (const b of Buffer.concat([head.subarray(4), data])) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
    crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
    return Buffer.concat([head, data, crc]);
}
class Pixels {
    constructor(w, h, background) {
        this.w = w; this.h = h; this.data = new Uint8Array(w * h * 4);
        if (background) this.rect(0, 0, w, h, background);
    }
    dot(x, y, hex) {
        if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
        const n = parseInt(hex.slice(1), 16), i = (y * this.w + x) * 4;
        this.data[i] = n >>> 16; this.data[i + 1] = n >>> 8 & 255;
        this.data[i + 2] = n & 255; this.data[i + 3] = 255;
    }
    rect(x, y, w, h, color) {
        for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) this.dot(xx, yy, color);
    }
    png() {
        const w = this.w * 2, h = this.h * 2, scan = w * 4 + 1;
        const raw = Buffer.alloc(scan * h);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const src = (Math.floor(y / 2) * this.w + Math.floor(x / 2)) * 4;
            const dst = y * scan + 1 + x * 4;
            raw.set(this.data.subarray(src, src + 4), dst);
        }
        const ihdr = Buffer.alloc(13);
        ihdr.writeUInt32BE(w); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
        return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
            pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw, {level: 9})),
            pngChunk('IEND', Buffer.alloc(0))]);
    }
}
const glyphs = {
    A:['010','101','111','101','101'], B:['110','101','110','101','110'],
    C:['011','100','100','100','011'], D:['110','101','101','101','110'],
    E:['111','100','110','100','111'], F:['111','100','110','100','100'],
    G:['011','100','101','101','011'], H:['101','101','111','101','101'],
    I:['111','010','010','010','111'], L:['100','100','100','100','111'],
    N:['101','111','111','111','101'], O:['010','101','101','101','010'],
    P:['110','101','110','100','100'], R:['110','101','110','101','101'],
    S:['011','100','010','001','110'], T:['111','010','010','010','010'],
    Y:['101','101','010','010','010'], ' ':['000','000','000','000','000']
};
function text(canvas, message, x, y, color, scale = 2) {
    for (const char of message) {
        for (const [yy, row] of glyphs[char].entries()) for (let xx = 0; xx < 3; xx++) {
            if (row[xx] === '1') canvas.rect(x + xx * scale, y + yy * scale, scale, scale, color);
        }
        x += 4 * scale;
    }
}
const bg = new Pixels(240, 180, '#77c8e6');
['#78cce6','#83d4e9','#94dce9','#a7e3e9','#b6e9e9'].forEach((c, i) => bg.rect(0, 38 + i * 20, 240, 20, c));
bg.rect(184, 24, 20, 20, '#f9df84'); bg.rect(188, 20, 12, 4, '#f9df84');
bg.rect(188, 44, 12, 4, '#eec45f');
function cloud(x, y) {
    bg.rect(x + 5, y, 17, 4, '#d5f5f0'); bg.rect(x, y + 4, 28, 6, '#f2fff2');
    bg.rect(x + 4, y + 10, 21, 3, '#d5f5f0'); bg.rect(x + 10, y - 3, 9, 3, '#f2fff2');
}
cloud(21, 37); cloud(115, 52); cloud(197, 68);
for (let x = 0; x < 240; x++) {
    bg.rect(x, Math.round(137 - 14 * Math.abs(Math.sin((x + 23) / 41))), 1, 37, '#7fc2ac');
    bg.rect(x, Math.round(155 - 10 * Math.abs(Math.sin((x - 47) / 32))), 1, 20, '#5f9f8b');
}
bg.rect(0, 163, 240, 17, '#856243'); bg.rect(0, 162, 240, 3, '#31695a');
bg.rect(0, 159, 240, 4, '#74bd65'); bg.rect(0, 158, 240, 1, '#b9df77');
for (let x = 5; x < 240; x += 14) {
    bg.rect(x, 168 + x % 3, 4, 2, '#ae8357'); bg.rect(x + 7, 175, 3, 2, '#634b44');
    bg.rect(x + 2, 156, 1, 2, '#398153');
}
text(bg, 'FLYING BIRD', 69, 11, '#25536a');
text(bg, 'FLYING BIRD', 69, 10, '#fff2c8');
text(bg, 'SPACE TO FLAP', 76, 31, '#25536a', 1);

function birdPixels(up) {
    const p = new Pixels(32, 32);
    p.rect(6, 13, 3, 9, '#514052'); p.rect(8, 10, 14, 15, '#514052');
    p.rect(11, 8, 11, 19, '#514052'); p.rect(21, 11, 4, 13, '#514052');
    p.rect(8, 12, 14, 12, '#f4b64c'); p.rect(11, 10, 11, 15, '#ffd36a');
    p.rect(15, 24, 6, 2, '#e7a052'); p.rect(4, 17, 4, 4, '#e17f55');
    if (up) {
        p.rect(10, 8, 4, 9, '#514052'); p.rect(11, 5, 7, 12, '#fff0ae');
        p.rect(12, 4, 5, 2, '#514052'); p.rect(13, 6, 4, 6, '#ffe394');
    } else {
        p.rect(9, 17, 12, 9, '#514052'); p.rect(10, 17, 10, 7, '#fff0ae');
        p.rect(12, 20, 7, 3, '#ffe394');
    }
    p.rect(21, 12, 5, 7, '#514052'); p.rect(22, 13, 4, 5, '#fffdf0');
    p.rect(24, 14, 2, 3, '#283c51'); p.dot(24, 14, '#ffffff');
    p.rect(24, 19, 5, 3, '#514052'); p.rect(25, 19, 5, 2, '#f38e50');
    p.rect(25, 22, 3, 1, '#c36648'); p.rect(20, 20, 2, 2, '#f69973');
    return p;
}
const pipePixels = new Pixels(48, 180);
function pipeSection(top, bottom, capAtTop) {
    const y = capAtTop ? top + 8 : top, height = bottom - top - 8;
    pipePixels.rect(9, y, 31, height, '#265a4d');
    pipePixels.rect(11, y, 26, height, '#43a86b'); pipePixels.rect(14, y, 5, height, '#82d67b');
    pipePixels.rect(35, y, 3, height, '#31805c');
    const cap = capAtTop ? top : bottom - 8;
    pipePixels.rect(5, cap, 39, 8, '#24544b'); pipePixels.rect(7, cap + 1, 35, 5, '#66c978');
    pipePixels.rect(10, cap + 1, 5, 5, '#b6e985'); pipePixels.rect(39, cap + 1, 3, 5, '#367a58');
    pipePixels.rect(8, cap + 7, 33, 1, '#1f4546');
    for (let yy = y + 7; yy < y + height - 4; yy += 13) {
        pipePixels.rect(26, yy, 2, 2, '#338d60'); pipePixels.rect(17, yy + 4, 3, 1, '#a4dc7c');
    }
}
pipeSection(0, 62, false); pipeSection(118, 180, true);
function replaceCostume(target, existing, bytes, name, cx, cy) {
    const assetId = md5(bytes); zip.file(`${assetId}.png`, bytes);
    target.costumes[target.costumes.indexOf(existing)] = {...existing, name, assetId,
        md5ext: `${assetId}.png`, dataFormat: 'png', bitmapResolution: 1,
        rotationCenterX: cx, rotationCenterY: cy};
}
replaceCostume(stage, stage.costumes[0], bg.png(), '像素天空', 240, 180);
replaceCostume(bird, bird.costumes[0], birdPixels(false).png(), '收翼', 32, 32);
const wing = birdPixels(true).png(), wingId = md5(wing); zip.file(`${wingId}.png`, wing);
bird.costumes.push({...bird.costumes[0], id: randomUUID(), libraryId: randomUUID(),
    name: '展翼', assetId: wingId, md5ext: `${wingId}.png`});
replaceCostume(pipe, pipe.costumes[0], pipePixels.png(), '像素管道', 48, 180);
bird.currentCostume = 0;
for (const name of Object.keys(zip.files)) if (name.endsWith('.svg')) zip.remove(name);

// The music editor stores a playable PCM rendering plus editable Score JSON
// compressed as a gsco RIFF chunk. Keep the note events and waveform together.
const rate = 22050, bpm = 125, beatSeconds = 60 / bpm, songBeats = 16;
const patch = wave => ({
    osc1: {wave, octave: 0, semis: 0, detune: 0, unison: 1, spread: 0, stereo: 0, level: .8},
    osc2: {wave: 'sine', octave: 0, semis: 0, detune: 0, unison: 1, spread: 0, stereo: 0, level: 0},
    noise: {color: 'white', level: 0}, fm: 0,
    filter: {kind: 'lowpass', cutoff: 10000, resonance: 0, envAmount: 0, keyTrack: 0},
    ampEnv: {attack: .005, decay: .08, sustain: .48, release: .08},
    filterEnv: {attack: .005, decay: .08, sustain: .48, release: .08},
    lfo1: {wave: 'sine', rate: 5, sync: false, depth: 0, target: 'pitch', delay: 0},
    lfo2: {wave: 'sine', rate: 5, sync: false, depth: 0, target: 'filter', delay: 0},
    glide: 0, mono: false, level: .75
});
function track(id, name, colour, wave, volume, events) {
    return {id, name, colour, instrument: {type: 'synth', patch: patch(wave)},
        volume, pan: 0, mute: false, solo: false, effects: [],
        regions: [{id: `region-${id}`, name, at: 0, length: songBeats,
            notes: events.map(([start, length, pitch, velocity], i) =>
                ({id: `${id}-${i}`, start, length, pitch, velocity}))}]};
}
const melody = [[0,.5,76],[.5,.5,79],[1,.75,81],[2,.5,79],[2.5,.5,76],[3,.75,74],
    [4,.5,76],[4.5,.5,79],[5,.5,83],[5.5,.5,81],[6,.5,79],[6.5,.5,76],[7,1,74],
    [8,.5,72],[8.5,.5,76],[9,.75,79],[10,.5,76],[10.5,.5,74],[11,.75,72],
    [12,.5,74],[12.5,.5,76],[13,.5,79],[13.5,.5,76],[14,.5,74],[14.5,.5,72],[15,.55,67]];
const chords = [[0,[60,64,67]],[4,[57,60,64]],[8,[53,57,60]],[12,[55,59,62]]]
    .flatMap(([at, pitches]) => pitches.map(pitch => [at, 3.5, pitch, 57]));
const bass = [[0,48],[2,55],[4,45],[6,52],[8,41],[10,48],[12,43],[14,50]]
    .map(([at, pitch]) => [at, 1.55, pitch, 75]);
const pulse = Array.from({length: songBeats * 2}, (_, i) =>
    [i / 2, .12, i % 4 === 0 ? 84 : 76, i % 4 === 0 ? 49 : 31]);
const score = {bpm, tempoMap: [], meter: [{bar: 0, num: 4, den: 4}],
    key: [{bar: 0, tonic: 0, mode: 'major'}], swing: 0, loop: {from: 0, to: 16},
    master: {volume: .8, limiter: true}, markers: [{id: 'pixel-loop', at: 0, name: '像素飞行循环'}],
    tracks: [track('lead', '方波旋律', 0, 'square', .65, melody.map(n => [...n, 82])),
        track('chord', '柔和和声', 1, 'triangle', .33, chords),
        track('bass', '三角低音', 2, 'triangle', .43, bass),
        track('pulse', '八分节拍', 3, 'sine', .18, pulse)]};
const hz = midi => 440 * 2 ** ((midi - 69) / 12);
const osc = (wave, phase) => wave === 'square' ? (phase % 1 < .5 ? 1 : -1) :
    wave === 'triangle' ? 1 - 4 * Math.abs(phase % 1 - .5) : Math.sin(phase * 2 * Math.PI);
const music = new Float32Array(Math.round(songBeats * beatSeconds * rate));
for (const lane of score.tracks) for (const note of lane.regions[0].notes) {
    const begin = Math.round(note.start * beatSeconds * rate);
    const sustain = note.length * beatSeconds;
    const length = Math.min(music.length - begin, Math.round((sustain + .08) * rate));
    for (let i = 0; i < length; i++) {
        const time = i / rate, attack = Math.min(1, time / .008);
        const tail = time < sustain ? Math.exp(-time * (lane.id === 'pulse' ? 19 : 2.6)) :
            Math.max(0, 1 - (time - sustain) / .08) * Math.exp(-sustain * 2.6);
        music[begin + i] += osc(lane.instrument.patch.osc1.wave, time * hz(note.pitch)) *
            attack * tail * lane.volume * note.velocity / 127 * .21;
    }
}
for (let i = 0; i < 200; i++) music[music.length - 1 - i] *= i / 200;
function riffChunk(name, body) {
    const out = Buffer.alloc(8 + body.length + (body.length & 1));
    out.write(name); out.writeUInt32LE(body.length, 4); body.copy(out, 8);
    return out;
}
function wav(samples, extras = {}) {
    const fmt = Buffer.alloc(16);
    fmt.writeUInt16LE(1); fmt.writeUInt16LE(1, 2); fmt.writeUInt32LE(rate, 4);
    fmt.writeUInt32LE(rate * 2, 8); fmt.writeUInt16LE(2, 12); fmt.writeUInt16LE(16, 14);
    const pcm = Buffer.alloc(samples.length * 2);
    for (let i = 0; i < samples.length; i++) {
        pcm.writeInt16LE(Math.round(32767 * Math.max(-1, Math.min(1, samples[i]))), i * 2);
    }
    const parts = [riffChunk('fmt ', fmt), riffChunk('data', pcm)];
    for (const [name, value] of Object.entries(extras)) {
        parts.push(riffChunk(name, gzipSync(Buffer.from(JSON.stringify(value)))));
    }
    const payload = Buffer.concat(parts), header = Buffer.alloc(12);
    header.write('RIFF'); header.writeUInt32LE(payload.length + 4, 4); header.write('WAVE', 8);
    return Buffer.concat([header, payload]);
}
function effect(kind) {
    const durations = {flap: .17, point: .36, crash: .48};
    const samples = new Float32Array(Math.round(durations[kind] * rate));
    let noise = 0x1234abcd;
    for (let i = 0; i < samples.length; i++) {
        const t = i / rate, u = i / samples.length;
        noise ^= noise << 13; noise ^= noise >>> 17; noise ^= noise << 5;
        const n = (noise >>> 0) / 0xffffffff * 2 - 1;
        const env = Math.sin(Math.PI * u) ** .65 * (1 - .38 * u);
        let wave;
        if (kind === 'flap') wave = .8 * osc('square', t * (590 - 280 * u)) + .2 * n;
        else if (kind === 'point') {
            const note = u < .48 ? 880 : 1174.66;
            wave = .72 * Math.sin(2 * Math.PI * t * note) + .28 * osc('square', t * note);
        } else wave = .57 * n + .43 * osc('triangle', t * (180 - 130 * u));
        samples[i] = wave * env * (kind === 'crash' ? .29 : .21);
    }
    return samples;
}
function addSound(target, name, bytes, sampleCount) {
    const assetId = md5(bytes); zip.file(`${assetId}.wav`, bytes);
    target.sounds.push({name, assetId, dataFormat: 'wav', format: '', rate,
        sampleCount, md5ext: `${assetId}.wav`});
}
addSound(stage, '像素飞行·四轨循环', wav(music, {gsco: score}), music.length);
for (const [name, kind, target] of [['扑翼','flap',bird],['得分','point',pipe],['碰撞','crash',bird]]) {
    const sound = effect(kind); addSound(target, name, wav(sound), sound.length);
}

function block(target, opcode, parent, extra = {}) {
    const id = randomUUID();
    target.blocks[id] = {opcode, next: null, parent, inputs: {}, fields: {},
        shadow: false, topLevel: false, ...extra};
    return id;
}
function after(target, id, opcode) {
    const before = target.blocks[id], next = before.next;
    const made = block(target, opcode, id, {next});
    before.next = made;
    if (next) target.blocks[next].parent = made;
    return made;
}
function play(target, id, name) {
    const playId = after(target, id, 'sound_play');
    const menu = block(target, 'sound_sounds_menu', playId,
        {shadow: true, fields: {SOUND_MENU: [name, null]}});
    target.blocks[playId].inputs.SOUND_MENU = [1, menu];
    return playId;
}

// A separate green-flag thread loops the PCM; death stops the currently
// playing sound, then this thread detects the finished flag and exits.
const flag = block(stage, 'event_whenflagclicked', null, {topLevel: true, x: 520, y: 60});
const forever = block(stage, 'control_forever', flag); stage.blocks[flag].next = forever;
const bgPlay = block(stage, 'sound_playuntildone', forever);
const bgMenu = block(stage, 'sound_sounds_menu', bgPlay,
    {shadow: true, fields: {SOUND_MENU: ['像素飞行·四轨循环', null]}});
stage.blocks[bgPlay].inputs.SOUND_MENU = [1, bgMenu];
stage.blocks[forever].inputs.SUBSTACK = [2, bgPlay];
const check = after(stage, bgPlay, 'control_if');
const eq = block(stage, 'operator_equals', check);
const ended = block(stage, 'data_variable', eq,
    {fields: {VARIABLE: ['结束', 'flying-bird-over']}});
stage.blocks[eq].inputs.OPERAND1 = [3, ended, [12, '结束', 'flying-bird-over']];
stage.blocks[eq].inputs.OPERAND2 = [1, [4, '1']];
stage.blocks[check].inputs.CONDITION = [2, eq];
const stop = block(stage, 'control_stop', check,
    {fields: {STOP_OPTION: ['this script', null]}});
stage.blocks[check].inputs.SUBSTACK = [2, stop];

const initShow = Object.entries(bird.blocks).find(([, b]) => b.opcode === 'looks_show')[0];
const initCostume = after(bird, initShow, 'looks_switchcostumeto');
const initMenu = block(bird, 'looks_costume', initCostume,
    {shadow: true, fields: {COSTUME: ['收翼', null]}});
bird.blocks[initCostume].inputs.COSTUME = [1, initMenu];
const flap = Object.entries(bird.blocks).find(([, b]) => b.opcode === 'data_setvariableto' &&
    b.fields?.VARIABLE?.[0] === '速度Y' && b.inputs.VALUE?.[1]?.[1] === '7.8')[0];
const wingSwitch = after(bird, flap, 'looks_nextcostume');
play(bird, wingSwitch, '扑翼');
const death = Object.entries(bird.blocks).find(([, b]) => b.opcode === 'data_setvariableto' &&
    b.fields?.VARIABLE?.[0] === '结束' && b.inputs.VALUE?.[1]?.[1] === '1')[0];
const silence = after(bird, death, 'sound_stopallsounds');
play(bird, silence, '碰撞');
const scoreBlock = Object.entries(pipe.blocks).find(([, b]) => b.opcode === 'data_changevariableby' &&
    b.fields?.VARIABLE?.[0] === '得分')[0];
play(pipe, scoreBlock, '得分');

zip.file('project.json', JSON.stringify(project));
const output = resolve('examples/flying-bird-pixel-music.sb3');
await writeFile(output, await zip.generateAsync({type: 'nodebuffer', compression: 'DEFLATE'}));
console.log(`${output}: ${project.targets.map(t =>
    `${t.name} ${t.costumes.length} PNG / ${t.sounds.length} WAV`).join(', ')}`);
