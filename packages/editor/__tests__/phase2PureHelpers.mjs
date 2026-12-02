import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Same trusted-source transpilation pattern as extensionSourcePreview.mjs.
// Only translation is stubbed. All writer, flattening, loss and EBML logic is real.
const paths = {
    '@/sound2/model/score': '../src/sound2/model/score.ts',
    '@/sound2/io/midiOut': '../src/sound2/io/midiOut.ts',
    '../model/score': '../src/sound2/model/score.ts',
    '../model/time': '../src/sound2/model/time.ts',
    './time': '../src/sound2/model/time.ts',
    './webmDuration': '../src/paint/webmDuration.ts'
};
const cache = new Map();
function load(path) {
    const file = new URL(path, import.meta.url);
    if (cache.has(file.href)) return cache.get(file.href).exports;
    const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
        compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}
    }).outputText;
    const module = {exports: {}};
    cache.set(file.href, module);
    const require = name => {
        if (name === '@/i18n') return {t: (text, values = {}) =>
            text.replace(/\{(\w+)\}/g, (match, key) => String(values[key] ?? match))};
        assert.ok(Object.hasOwn(paths, name), `Unexpected dependency ${name}: do not silently mock it`);
        return load(paths[name]);
    };
    new Function('require', 'module', 'exports', compiled)(require, module, module.exports);
    return module.exports;
}
const {midiLosses} = load('../src/files/midiLoss.ts');
const {writeMidi} = load('../src/sound2/io/midiOut.ts');
const {defaultTrackEffects} = load('../src/sound2/model/score.ts');
const {gifWebmTiming} = load('../src/paint/exportGifWebm.ts');
const {withWebmDuration} = load('../src/paint/webmDuration.ts');
const gm = (program = 0, variant) => ({type: 'gm', program, ...(variant === undefined ? {} : {variant})});
const note = {id: 'n', start: 0, length: 0.5, pitch: 60, velocity: 100};
const region = (at = 0, extra = {}) => ({id: `r${at}`, at, length: 1, notes: [{...note}], ...extra});
const track = (extra = {}) => ({id: 't', name: 'fixture', instrument: gm(), regions: [region()],
    volume: 0.8, pan: 0, effects: defaultTrackEffects(), ...extra});
const score = (...tracks) => ({bpm: 120, tempoMap: [], meter: [], key: [], tracks,
    master: {volume: 1, limiter: true, effects: []}});
const curve = kind => ({kind, points: [{at: 0, value: 0.5}, {at: 0.5, value: 0.75}]});
const mixLoss = '混音、效果和自动化不能写入 MIDI';

// Independent SMF reader: inspect emitted bytes rather than mocking events or
// round-tripping through an importer that might share the same writer mistake.
function midiEvents(bytes, trackIndex = 1) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    assert.equal(Buffer.from(bytes.subarray(0, 4)).toString(), 'MThd');
    assert.equal(view.getUint16(8), 1);
    assert.equal(view.getUint16(12), 480);
    let at = 8 + view.getUint32(4);
    for (let i = 0; i < trackIndex; i++) at += 8 + view.getUint32(at + 4);
    assert.equal(Buffer.from(bytes.subarray(at, at + 4)).toString(), 'MTrk');
    const end = at + 8 + view.getUint32(at + 4);
    at += 8;
    let tick = 0;
    const result = [];
    const vlq = () => {let value = 0, byte; do {byte = bytes[at++]; value = value * 128 + (byte & 127);} while (byte & 128); return value;};
    while (at < end) {
        tick += vlq();
        const status = bytes[at++];
        assert.ok(status >= 0x80, 'writer emits explicit status, not running status');
        if (status === 0xff) {
            const type = bytes[at++];
            const length = vlq();
            at += length;
            if (type === 0x2f) break;
            continue;
        }
        const count = [0xc0, 0xd0].includes(status & 0xf0) ? 1 : 2;
        result.push({tick, data: [...bytes.subarray(at, at + count)].reduce((a, b) => [...a, b], [status])});
        at += count;
    }
    assert.equal(at, end);
    return result;
}
const banksAndPrograms = events => events.filter(({data}) => (data[0] & 0xf0) === 0xc0 ||
    ((data[0] & 0xf0) === 0xb0 && data[1] === 0));

test('MIDI bank resets to zero for standard GM and builtin regions, before their notes', () => {
    const input = score(track({instrument: gm(0, 8), regions: [
        region(0), region(1, {instrument: gm(0)}),
        region(2, {instrument: gm(0, 8)}), region(3, {instrument: {type: 'builtin', index: 0}})
    ]}));
    const before = structuredClone(input);
    const events = midiEvents(writeMidi(input));
    assert.deepEqual(banksAndPrograms(events), [
        {tick: 0, data: [0xb0, 0, 8]}, {tick: 0, data: [0xc0, 0]},
        {tick: 480, data: [0xb0, 0, 0]}, {tick: 480, data: [0xc0, 0]},
        {tick: 960, data: [0xb0, 0, 8]}, {tick: 960, data: [0xc0, 0]},
        {tick: 1440, data: [0xb0, 0, 0]}, {tick: 1440, data: [0xc0, 0]}
    ]);
    for (const tick of [0, 480, 960, 1440]) {
        const sameTick = events.filter(event => event.tick === tick);
        assert.ok(sameTick.findIndex(event => event.data[0] === 0xc0) <
            sameTick.findIndex(event => event.data[0] === 0x90));
    }
    assert.deepEqual(input, before);
    assert.deepEqual(midiLosses(input), []);
});

test('same program with a changed bank emits a change; absent bank begins explicitly at zero', () => {
    const events = midiEvents(writeMidi(score(track({instrument: gm(40), regions: [
        region(0), region(1, {instrument: gm(40, 16)}), region(2, {instrument: gm(40, 16)})
    ]}))));
    assert.deepEqual(banksAndPrograms(events), [
        {tick: 0, data: [0xb0, 0, 0]}, {tick: 0, data: [0xc0, 40]},
        {tick: 480, data: [0xb0, 0, 16]}, {tick: 480, data: [0xc0, 40]}
    ]);
});

test('GM drums keep channel 10/program selection and nonzero bank is honestly reported as loss', () => {
    const input = score(track({instrument: {...gm(8, 2), drums: true}}));
    const events = midiEvents(writeMidi(input));
    // A redundant identical drum program change is legal; assert the semantics,
    // not an incidental count (nonzero drum variant is unsupported by the writer).
    const programs = banksAndPrograms(events);
    assert.ok(programs.length > 0);
    for (const event of programs) assert.deepEqual(event, {tick: 0, data: [0xc9, 8]});
    assert.ok(events.some(event => event.data[0] === 0x99 && event.data[1] === 60));
    assert.deepEqual(midiLosses(input), ['1 条自制音色/音频轨无法还原为 MIDI 乐器']);
    assert.deepEqual(midiLosses(score(track({instrument: {...gm(8, 0), drums: true}}))), []);
});

test('loss predicate counts affected tracks once, including audio and region drum-channel mismatch', () => {
    const bad = track({instrument: {type: 'synth'}, regions: [region(0, {audio: {}}), region(1)]});
    const mismatch = track({regions: [region(0, {instrument: {type: 'drums'}})]});
    assert.deepEqual(midiLosses(score(bad, mismatch)), ['2 条自制音色/音频轨无法还原为 MIDI 乐器']);
    assert.deepEqual(midiLosses(score(track({instrument: {type: 'builtin', index: 0}}),
        track({instrument: {type: 'drums'}, regions: [region(0, {instrument: {...gm(8), drums: true}})]}))), []);
});

for (const kind of ['bend', 'modulation', 'expression', 'pressure', 'pan', 'volume']) {
    test(`region ${kind} performance curve is preserved without a spurious loss warning`, () => {
        const input = score(track({regions: [region(0, {automation: [curve(kind)]})]}));
        assert.deepEqual(midiLosses(input), []);
        const events = midiEvents(writeMidi(input));
        const matches = ({data}) => kind === 'bend' ? data[0] === 0xe0 : kind === 'pressure' ? data[0] === 0xd0 :
            data[0] === 0xb0 && data[1] === {modulation: 1, expression: 11, pan: 10, volume: 7}[kind];
        const written = events.filter(matches);
        assert.equal(written.length, 11, 'ten interpolation steps plus initial point; no competing static CC');
        assert.equal(written[0].tick, 0);
        assert.equal(written.at(-1).tick, 240);
        if (kind !== 'bend') {
            assert.equal(written[0].data.at(-1), 64);
            assert.equal(written.at(-1).data.at(-1), 95);
        } else {
            assert.deepEqual(events.filter(({data}) => data[0] === 0xb0 && [101, 100, 6].includes(data[1]))
                .map(({data}) => data), [[0xb0, 101, 0], [0xb0, 100, 0], [0xb0, 6, 2]]);
        }
    });
}

test('effect curves and track automation only warn when populated; empty performance curves do not warn', () => {
    assert.deepEqual(midiLosses(score(track({regions: [region(0, {automation: [curve('effect')]})]}))), [mixLoss]);
    assert.deepEqual(midiLosses(score(track({automation: [curve('volume')]}))), [mixLoss]);
    assert.deepEqual(midiLosses(score(track({automation: [{kind: 'effect', points: []}],
        regions: [region(0, {automation: [{kind: 'effect', points: []}, {kind: 'bend', points: []}]})]}))), []);
});

test('default effect identity and dry tracks are not losses; changed settings/sends/routing/master are', () => {
    assert.deepEqual(midiLosses(score(track({effects: defaultTrackEffects().map(effect => ({...effect, id: 'different'}))}))), []);
    assert.deepEqual(midiLosses(score(track({effects: [], sends: {bus: 0}}))), []);
    for (const extra of [
        {effects: defaultTrackEffects().map(effect => ({...effect, mix: effect.mix + 0.1}))},
        {sends: {bus: 0.1}}, {output: 'bus'}
    ]) assert.deepEqual(midiLosses(score(track(extra))), [mixLoss]);
    for (const extra of [{buses: [{}]}, {master: {volume: 0.5, limiter: true, effects: []}},
        {master: {volume: 1, limiter: false, effects: []}}, {master: {volume: 1, limiter: true, effects: [{}]}}]) {
        assert.deepEqual(midiLosses({...score(track()), ...extra}), [mixLoss]);
    }
});

const gifDoc = (repeat = -1, delays = [10, 75, 123.5]) => ({repeat,
    frames: delays.map(delayMs => ({delayMs})), width: 1, height: 1});
test('GIF timing retains unequal frame delays and maps infinite/once/finite repeats correctly', () => {
    for (const [repeat, passes] of [[-1, 1], [0, 1], [1, 2], [3, 4]]) {
        const input = gifDoc(repeat);
        const before = structuredClone(input);
        const timing = gifWebmTiming(input);
        assert.deepEqual(timing, {passes, delays: [10, 75, 123.5]});
        assert.equal(timing.delays.reduce((a, b) => a + b, 0) * passes, 208.5 * passes);
        assert.deepEqual(input, before);
        assert.notEqual(timing.delays, input.frames);
    }
});
test('GIF timing rejects missing frames, invalid repeats and nonfinite/subminimum delays', () => {
    for (const repeat of [-2, 0.5, NaN, Infinity]) assert.throws(() => gifWebmTiming(gifDoc(repeat)), /GIF 没有可用的帧/);
    assert.throws(() => gifWebmTiming(gifDoc(-1, [])), /GIF 没有可用的帧/);
    for (const delay of [0, 9.99, -1, NaN, Infinity, -Infinity])
        assert.throws(() => gifWebmTiming(gifDoc(-1, [delay])), /GIF 帧延时无效/);
});

// Minimal EBML fixtures, not a mocked parser or encoder. Distinct cluster payload
// and Info neighbors make metadata-only preservation observable byte for byte.
const concat = (...parts) => Uint8Array.from(parts.flatMap(part => [...part]));
function sizeBytes(length, width = 1) {
    const result = new Uint8Array(width);
    for (let i = width - 1; i >= 0; i--) {result[i] = length % 256; length = Math.floor(length / 256);}
    result[0] |= 1 << (8 - width);
    return result;
}
const element = (id, body, width = 1) => concat(id, sizeBytes(body.length, width), body);
const INFO = [0x15, 0x49, 0xa9, 0x66], SEGMENT = [0x18, 0x53, 0x80, 0x67];
const scaleEntry = element([0x2a, 0xd7, 0xb1], [0x1e, 0x84, 0x80]); // 2,000,000 ns
const neighbor = element([0x4d, 0x80], [0x66, 0x69, 0x78]);
const cluster = element([0x1f, 0x43, 0xb6, 0x75], [0xe7, 0x81, 0x00, 0xa3, 0x84, 0x81, 0x00, 0x00, 0x80]);
const ebml = element([0x1a, 0x45, 0xdf, 0xa3], []);
function fixture(infoBody, {unknown = false, width = 2, infoWidth = 2} = {}) {
    const info = element(INFO, infoBody, infoWidth);
    const body = concat(info, cluster);
    return concat(ebml, SEGMENT, unknown ? [0x01, 255, 255, 255, 255, 255, 255, 255] : sizeBytes(body.length, width), body);
}
function entries(bytes, start = 0, end = bytes.length) {
    const result = [];
    for (let at = start; at < end;) {
        const begin = at;
        let idWidth = 1;
        while (!(bytes[at] & (0x80 >> (idWidth - 1)))) idWidth++;
        const id = Buffer.from(bytes.subarray(at, at + idWidth)).toString('hex');
        at += idWidth;
        const sizeAt = at;
        let width = 1;
        while (!(bytes[at] & (0x80 >> (width - 1)))) width++;
        let length = bytes[at] & (0xff >> width);
        let unknown = length === (0xff >> width);
        for (let i = 1; i < width; i++) {length = length * 256 + bytes[at + i]; unknown &&= bytes[at + i] === 255;}
        at += width;
        const limit = unknown ? end : at + length;
        assert.ok(limit <= end);
        result.push({id, start: begin, body: at, end: limit, sizeAt, width, unknown});
        at = limit;
    }
    return result;
}
async function inspectPatched(input, durationMs) {
    const blob = await withWebmDuration(new Blob([input], {type: 'video/webm'}), durationMs);
    assert.equal(blob.type, 'video/webm');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const segment = entries(bytes).find(item => item.id === '18538067');
    const children = entries(bytes, segment.body, segment.end);
    const info = children.find(item => item.id === '1549a966');
    const fields = entries(bytes, info.body, info.end);
    const duration = fields.filter(item => item.id === '4489');
    assert.equal(duration.length, 1);
    assert.equal(duration[0].end - duration[0].body, 8);
    const value = new DataView(bytes.buffer).getFloat64(duration[0].body);
    assert.deepEqual(bytes.subarray(children[1].start, children[1].end), cluster);
    assert.deepEqual(bytes.subarray(0, ebml.length), ebml);
    const retained = fields.filter(item => item.id !== '4489').map(item => bytes.subarray(item.start, item.end));
    return {bytes, segment, info, value, retained};
}

test('WebM inserts Duration with default scale and preserves frame/timestamp bytes', async () => {
    const input = fixture(neighbor);
    const before = input.slice();
    const result = await inspectPatched(input, 321.5);
    assert.equal(result.value, 321.5);
    assert.equal(result.bytes.length, input.length + 11);
    assert.deepEqual(concat(...result.retained), neighbor);
    assert.deepEqual(input, before);
});

test('WebM converts milliseconds using TimecodeScale and preserves unknown Segment size', async () => {
    const input = fixture(concat(scaleEntry, neighbor), {unknown: true});
    const result = await inspectPatched(input, 750);
    assert.equal(result.value, 375);
    assert.equal(result.segment.unknown, true);
    assert.deepEqual(result.bytes.subarray(result.segment.sizeAt, result.segment.body),
        Uint8Array.from([0x01, 255, 255, 255, 255, 255, 255, 255]));
    assert.deepEqual(concat(...result.retained), concat(scaleEntry, neighbor));
});

for (const floatWidth of [4, 8]) {
    test(`WebM overwrites existing float${floatWidth * 8} Duration, updating finite ancestor sizes`, async () => {
        const oldFloat = new Uint8Array(floatWidth);
        const view = new DataView(oldFloat.buffer);
        if (floatWidth === 4) view.setFloat32(0, 1); else view.setFloat64(0, 1);
        const input = fixture(concat(scaleEntry, element([0x44, 0x89], oldFloat), neighbor));
        const result = await inspectPatched(input, 500);
        assert.equal(result.value, 250);
        assert.equal(result.bytes.length, input.length + 8 - floatWidth);
        assert.deepEqual(concat(...result.retained), concat(scaleEntry, neighbor));
        const twice = await inspectPatched(result.bytes, 900);
        assert.equal(twice.value, 450);
        assert.equal(twice.bytes.length, result.bytes.length);
    });
}

test('WebM refuses invalid metadata, duration, bounds and size overflow without mutating input', async () => {
    const zeroScale = element([0x2a, 0xd7, 0xb1], [0]);
    const cases = [
        [ebml, 100, /Segment missing/],
        [concat(SEGMENT, [0x80]), 100, /Info missing/],
        [concat(SEGMENT, [0xff], INFO, [0xff]), 100, /Info missing/],
        [fixture(zeroScale), 100, /Invalid WebM duration/],
        [fixture(neighbor), 0, /Invalid WebM duration/],
        [fixture(neighbor), -1, /Invalid WebM duration/],
        [fixture(neighbor), NaN, /Invalid WebM duration/],
        [fixture(neighbor), Infinity, /Invalid WebM duration/],
        [fixture(neighbor), -Infinity, /Invalid WebM duration/],
        [Uint8Array.from([0]), 100, /Invalid WebM element/],
        [Uint8Array.from([...SEGMENT, 0x85, 0]), 100, /Invalid WebM bounds/],
        [fixture(element([0xec], new Uint8Array(118)), {infoWidth: 1}), 100, /WebM size overflow/],
        [fixture(element([0xec], new Uint8Array(102)), {width: 1, infoWidth: 1}), 100, /WebM size overflow/]
    ];
    for (const [input, milliseconds, message] of cases) {
        const before = input.slice();
        await assert.rejects(withWebmDuration(new Blob([input]), milliseconds), message);
        assert.deepEqual(input, before);
    }
});
