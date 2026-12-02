import {test} from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {decodeProjectOutput, writeProjectOutput} from '../lib/project-output.mjs';import {validateToolArgs,requiresBinding} from '../lib/tool-contract.mjs';
const bytes=Buffer.from([0x50,0x4b,0x03,0x04,1,2,3]);const result={mime:'application/x.scratch.sb3',encoding:'base64',content:bytes.toString('base64'),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
test('native export output verifies private transfer bytes before file write',()=>{assert.deepEqual(decodeProjectOutput(result,'out.sb3'),bytes);for(const invalid of [{...result,mime:'image/png'},{...result,bytes:0},{...result,sha256:'0'.repeat(64)},{...result,content:result.content+' '},{...result,content:Buffer.from('html').toString('base64')}])assert.throws(()=>decodeProjectOutput(invalid,'out.sb3'),e=>e.code==='E_EXPORT_OUTPUT');assert.throws(()=>decodeProjectOutput(result,'out.zip'));});
test('valid large canonical SB3 base64 is linear and never regex-stack-overflows',()=>{for(const length of [4*1024*1024,8*1024*1024]){const data=Buffer.alloc(length,0x41);bytes.copy(data,0,0,4);const large={...result,content:data.toString('base64'),bytes:length,sha256:createHash('sha256').update(data).digest('hex')};assert.deepEqual(decodeProjectOutput(large,'large.sb3'),data);assert.throws(()=>decodeProjectOutput({...large,content:large.content.slice(0,-4)+'A==='},'large.sb3'),e=>e.code==='E_EXPORT_OUTPUT');}});
const fixture = () => {
 const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-project-output-'));
 return {directory, destination: path.join(directory, 'output.sb3'), cleanup() {
  const resolved = path.resolve(directory);
  assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
  assert.match(path.basename(resolved), /^gandi-project-output-/);
  fs.rmSync(resolved, {recursive: true, force: true});
 }};
};
const manifest = () => ({verifiedFrom: 'sb3/project.json-and-assets', verification: 'archive-structure',
 sceneCount: 1, targetCount: 2, spriteCount: 1, pageCount: 3, storedBlockCount: 7, primitiveInputCount: 1,
 opcodeCount: 1, extensionCount: 1, rigTargetCount: 0, rigObjectCount: 0, libraryEntryCount: 0, libraryFolderCount: 0,
 assetFileCount: 1, assetBytes: 3, referencedAssetCount: 1, missingAssetCount: 0, remoteReferenceCount: 0,
 opcodes: [{opcode: 'looks_say', count: 1}], extensions: ['pen'], scenes: [{id: 'scene', name: 'Main', targetCount: 2, pageCount: 3}],
 targets: [{id: 'sprite', name: 'Hero', sceneId: 'scene', isStage: false, pageCount: 3, storedBlockCount: 7, rig: false}],
 missingAssets: [], settings: {framerate: 60, width: 480, height: 360},
 truncated: {scenes: false, targets: false, opcodes: false, extensions: false, missingAssets: false}});
const error = code => Object.assign(new Error(code), {code});

test('complete fsynced temporary is hard-linked atomically and local path wins', () => {
 const f = fixture();
 try {
  const malicious = { ...result, path: '/private/remote-path.sb3', data: 'PRIVATE-ALIAS',
   generation: 'generation-1', projectJsonSha256: 'a'.repeat(64), manifest: manifest(), warnings: []};
  malicious.manifest.secret = {credential: 'PRIVATE-ALIAS'};
  malicious.manifest.targets[0].content = 'PRIVATE-ALIAS';
  malicious.manifest.settings.password = 'PRIVATE-ALIAS';
  const calls = [];
  const injected = {...fs, openSync(file, flags, mode) {calls.push(['open', flags, mode]); return fs.openSync(file, flags, mode);},
   fsyncSync(fd) {calls.push(['fsync']); fs.fsyncSync(fd);}, closeSync(fd) {calls.push(['close']); fs.closeSync(fd);},
   linkSync(from, to) {calls.push(['link']); assert.equal(path.dirname(from), path.dirname(to)); fs.linkSync(from, to);}};
  const actual = writeProjectOutput(malicious, f.destination, injected);
  assert.deepEqual(fs.readFileSync(f.destination), bytes);
  assert.equal(actual.path, f.destination);
  assert.deepEqual(Object.keys(actual), ['mime', 'encoding', 'bytes', 'sha256', 'projectJsonSha256', 'generation', 'manifest', 'warnings', 'path']);
  assert.equal(JSON.stringify(actual).includes('PRIVATE-ALIAS'), false);
  assert.equal(JSON.stringify(actual).includes('remote-path'), false);
  assert.deepEqual(calls, [['open', 'wx', 0o600], ['fsync'], ['close'], ['link']]);
  assert.deepEqual(fs.readdirSync(f.directory), ['output.sb3']);
 } finally {f.cleanup();}
});

test('partial ENOSPC, fsync and close failure never publish or retain a partial destination', () => {
 for (const stage of ['write', 'fsync', 'close']) {
  const f = fixture();
  try {
   let writes = 0;
   const injected = {...fs,
    writeSync(fd, buffer, offset, length, position) {
     if (stage === 'write' && writes++ === 1) throw error('ENOSPC');
     return fs.writeSync(fd, buffer, offset, stage === 'write' ? Math.min(3, length) : length, position);
    },
    fsyncSync(fd) {if (stage === 'fsync') throw error('ENOSPC'); fs.fsyncSync(fd);},
    closeSync(fd) {fs.closeSync(fd); if (stage === 'close') throw error('EIO');},
    linkSync() {assert.fail('failed preparation must not publish');}
   };
   assert.throws(() => writeProjectOutput(result, f.destination, injected), e => e.code === (stage === 'close' ? 'EIO' : 'ENOSPC'));
   assert.equal(fs.existsSync(f.destination), false);
   assert.deepEqual(fs.readdirSync(f.directory), []);
  } finally {f.cleanup();}
 }
});

test('pre-existing destination and racing writer are never overwritten, owned temporary cleans up', () => {
 for (const race of [false, true]) {
  const f = fixture();
  try {
   const original = Buffer.from('original private bytes');
   if (!race) fs.writeFileSync(f.destination, original);
   const injected = {...fs, linkSync(from, to) {
    if (race) fs.writeFileSync(to, original, {flag: 'wx'});
    fs.linkSync(from, to);
   }};
   assert.throws(() => writeProjectOutput(result, f.destination, injected), e => e.code === 'EEXIST');
   assert.deepEqual(fs.readFileSync(f.destination), original);
   assert.deepEqual(fs.readdirSync(f.directory), ['output.sb3']);
  } finally {f.cleanup();}
 }
});

test('destination symlink is not followed or overwritten', () => {
 const f = fixture();
 try {
  const original = path.join(f.directory, 'original');
  fs.writeFileSync(original, 'untouched');
  // Windows CI may lack symlink privilege; injected EEXIST covers publication semantics there.
  try {fs.symlinkSync(original, f.destination);} catch (e) {
   if (!['EPERM', 'EACCES'].includes(e.code)) throw e;
   const injected = {...fs, linkSync() {throw error('EEXIST');}};
   assert.throws(() => writeProjectOutput(result, f.destination, injected), e => e.code === 'EEXIST');
   assert.equal(fs.readFileSync(original, 'utf8'), 'untouched');
   return;
  }
  assert.throws(() => writeProjectOutput(result, f.destination), e => e.code === 'EEXIST');
  assert.equal(fs.lstatSync(f.destination).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(original, 'utf8'), 'untouched');
 } finally {f.cleanup();}
});

test('unsupported hard links fail closed without unsafe rename or destination write fallback', () => {
 const f = fixture();
 try {
  const injected = {...fs, linkSync() {throw error('EXDEV');}, renameSync() {assert.fail('no overwrite-capable fallback');}};
  assert.throws(() => writeProjectOutput(result, f.destination, injected), e => e.code === 'EXDEV');
  assert.deepEqual(fs.readdirSync(f.directory), []);
 } finally {f.cleanup();}
});

test('replaced temporary identity is refused and cleanup leaves non-owned replacement intact', () => {
 const f = fixture();
 try {
  let replacement;
  const injected = {...fs, closeSync(fd) {
   fs.closeSync(fd);
   const temporary = fs.readdirSync(f.directory).find(name => name.endsWith('.tmp'));
   replacement = path.join(f.directory, temporary);
   fs.renameSync(replacement, path.join(f.directory, 'owned-original'));
   fs.writeFileSync(replacement, 'other writer data');
  }, linkSync() {assert.fail('replaced temporary must not publish');}};
  assert.throws(() => writeProjectOutput(result, f.destination, injected), e => e.code === 'E_EXPORT_OUTPUT');
  assert.equal(fs.existsSync(f.destination), false);
  assert.equal(fs.readFileSync(replacement, 'utf8'), 'other writer data');
 } finally {f.cleanup();}
});

test('failure cleanup compares dev/ino before unlink and never removes a replaced temporary', () => {
 const f = fixture();
 try {
  let replacement;
  const injected = {...fs, linkSync(from) {
   fs.renameSync(from, path.join(f.directory, 'owned-original'));
   fs.writeFileSync(from, 'replacement belongs elsewhere'); replacement = from;
   throw error('EXDEV');
  }};
  assert.throws(() => writeProjectOutput(result, f.destination, injected), e => e.code === 'EXDEV');
  assert.equal(fs.readFileSync(replacement, 'utf8'), 'replacement belongs elsewhere');
  assert.equal(fs.existsSync(f.destination), false);
 } finally {f.cleanup();}
});

test('display-refresh framerate zero remains valid export metadata', () => {
 const f = fixture();
 try {const m=manifest();m.settings.framerate=0;const output=writeProjectOutput({...result,manifest:m},f.destination);assert.equal(output.manifest.settings.framerate,0);}
 finally {f.cleanup();}
});
test('invalid or oversized printable metadata is rejected before any file open', () => {
 const oversized = manifest();
 oversized.targets = Array.from({length: 128}, () => ({id: 'x'.repeat(256), name: 'x'.repeat(256), sceneId: 'x'.repeat(256),
  isStage: false, pageCount: 1, storedBlockCount: 1, rig: false}));
 const variants = [
  {manifest: {...manifest(), settings: {framerate: NaN, width: 480, height: 360}}},
  {manifest: {...manifest(), targets: Array(129).fill(manifest().targets[0])}},
  {manifest: {...manifest(), targets: [{...manifest().targets[0], name: {secret: 'nested'}}]}},
  {manifest: {...manifest(), pageCount: -1}}, {manifest: {...manifest(), verifiedFrom: 'arbitrary'}},
  {manifest: oversized}, {warnings: ['SECRET-DYNAMIC-WARNING']}, {generation: 'SECRET\ncontent'},
  {projectJsonSha256: 'not-a-hash'}
 ];
 for (const fields of variants) assert.throws(() => writeProjectOutput({...result, ...fields}, 'out.sb3', {
  openSync() {assert.fail('invalid metadata must not open any local file');}
 }), e => e.code === 'E_EXPORT_OUTPUT');
});

test('export/operation receipt require binding and reject path/approval forgery',()=>{for(const [name,args] of [['export_project',{}],['operation_status',{}],['cancel_operation',{operationId:'a'.repeat(32)}]]){validateToolArgs(name,args);assert.equal(requiresBinding(name,args),true);}for(const [name,args] of [['export_project',{path:'C:/private'}],['export_project',{maxBytes:8388609}],['operation_status',{status:'waiting-approval'}],['cancel_operation',{}]])assert.throws(()=>validateToolArgs(name,args),e=>e.code==='E_ARGS');});
