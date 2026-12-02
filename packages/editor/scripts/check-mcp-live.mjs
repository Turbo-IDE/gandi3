#!/usr/bin/env node
/** Manual browser acceptance: open a disposable editor tab with JS/SVG/PNG/WAV files first. */
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {createInterface} from 'node:readline/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

const crcTable = Array.from({length: 256}, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = (value & 1) ? (0xEDB88320 ^ (value >>> 1)) : value >>> 1;
    return value >>> 0;
});
const chunk = (type, data) => {
    const name = Buffer.from(type);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    let crc = 0xFFFFFFFF;
    for (const byte of Buffer.concat([name, data])) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE((crc ^ 0xFFFFFFFF) >>> 0);
    return Buffer.concat([size, name, data, checksum]);
};
const greenPng = () => {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(2, 0);
    header.writeUInt32BE(2, 4);
    header[8] = 8; header[9] = 6;
    const row = Buffer.from([0, 0, 255, 0, 255, 0, 255, 0, 255]);
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
        chunk('IDAT', deflateSync(Buffer.concat([row, row]))), chunk('IEND', Buffer.alloc(0))]);
};

const transport = new StdioClientTransport({command: process.execPath, args: ['scripts/gandi-mcp.mjs'],
    cwd: process.cwd(), stderr: 'pipe'});
const client = new Client({name: 'gandi3-live-acceptance', version: '1.0.0'});
const pairing = new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`Pairing code unavailable: ${output}`)), 10000);
    transport.stderr.on('data', chunk => {
        output += chunk.toString();
        const match = /pairing code: ([a-f0-9]{48})/.exec(output);
        if (match) { clearTimeout(timer); resolve(match[1]); }
    });
});
const tool = async (name, args) => {
    const response = await client.callTool({name, arguments: args});
    const result = JSON.parse(response.content[0].text);
    if (response.isError) throw Object.assign(new Error(result.message), result);
    return result;
};
const put = async (file, content) => {
    const before = await tool('read_file', {ref: file.id});
    const after = await tool('write_file', {ref: file.id, content, baseRev: before.rev});
    assert.notEqual(after.rev, before.rev, `${file.kind} did not change`);
    const readback = await tool('read_file', {ref: file.id});
    assert.equal(readback.rev, after.rev);
    assert.equal(readback.content, after.content);
    await assert.rejects(tool('write_file', {ref: file.id, content, baseRev: before.rev}), {code: 'E_CONFLICT'});
    return {file: file.path, oldRev: before.rev, newRev: after.rev};
};

const input = createInterface({input: process.stdin, output: process.stderr});
try {
    await client.connect(transport);
    const code = await pairing;
    console.error(`Pair the disposable editor with code ${code}. Press Enter here after its button says connected.`);
    await input.question('');
    // includeRig keeps the answer a plain array that matches get_overview.total
    const list = await tool('list_files', {includeRig: true});
    const overview = await tool('get_overview', {});
    assert.equal(overview.total, list.length);
    const kinds = ['blocks', 'code', 'svg', 'png', 'audio'];
    const entries = Object.fromEntries(kinds.map(kind => [kind, list.find(file => file.kind === kind)]));
    for (const kind of kinds) assert.ok(entries[kind], `Missing ${kind} test fixture`);
    for (const kind of ['overview', 'guide', 'sprite', 'order', 'engine', 'library']) {
        const entry = list.find(file => file.kind === kind);
        assert.ok(entry && !entry.writable, `Missing read-only ${kind} file`);
        assert.ok((await tool('read_file', {ref: entry.id})).content.length);
    }
    const beforeCheck = await tool('read_file', {ref: entries.blocks.id});
    const invalidDsl = 'event.whenflagclicked({}, () => { imaginary.block({}); });';
    const check = await tool('check', {ref: entries.blocks.id, content: invalidDsl});
    assert.equal(check.valid, false);
    assert.ok(check.diagnostics.some(diagnostic => diagnostic.code === 'E_UNKNOWN_BLOCK'));
    assert.equal((await tool('read_file', {ref: entries.blocks.id})).rev, beforeCheck.rev);
    await assert.rejects(tool('write_file', {ref: entries.blocks.id, content: invalidDsl,
        baseRev: beforeCheck.rev}), error => error.code === 'E_DSL' &&
        error.details?.some(diagnostic => diagnostic.code === 'E_UNKNOWN_BLOCK'));
    assert.ok((await tool('get_blocks_help', {query: 'motion_movesteps'}))
        .some(item => item.opcode === 'motion_movesteps'));
    assert.match(await tool('get_guide', {topic: 'syntax'}), /category\.opcode/);
    const dsl = await put(entries.blocks, 'event.whenflagclicked({}, () => { motion.movesteps({ STEPS: 12 }); });');
    assert.ok((await tool('search', {query: 'motion_movesteps', mode: 'opcode'}))
        .some(hit => hit.id === entries.blocks.id));
    const codeBefore = await tool('read_file', {ref: entries.code.id});
    const source = await put(entries.code, `${codeBefore.content}\n// MCP live acceptance\n`);
    const svgBefore = await tool('read_file', {ref: entries.svg.id});
    const svgContent = svgBefore.content.replace(/<svg\b/, '<svg data-mcp-live="yes"');
    assert.notEqual(svgContent, svgBefore.content);
    const svg = await put(entries.svg, svgContent);
    const bitmap = await put(entries.png, greenPng().toString('base64'));
    const soundBefore = await tool('read_file', {ref: entries.audio.id});
    const wav = Buffer.from(soundBefore.content, 'base64');
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    wav[wav.length - 1] ^= 1;
    const sound = await put(entries.audio, wav.toString('base64'));
    const soundAfter = await tool('read_file', {ref: entries.audio.id});
    assert.deepEqual(Buffer.from(soundAfter.content, 'base64'), wav);
    console.log(JSON.stringify({passed: true, dsl, source, svg, bitmap, sound}, null, 2));
} finally {
    input.close();
    await client.close();
}
