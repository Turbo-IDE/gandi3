import {createHash, randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const fail=message=>{throw Object.assign(new Error(message),{code:'E_EXPORT_OUTPUT'});};
/** Validate bytes before any local file is opened; this never interprets or executes archive content. */
export const decodeProjectOutput=(result,destination)=>{
 if(path.extname(destination).toLowerCase()!=='.sb3')fail('Output path must end in .sb3');
 if(result?.mime!=='application/x.scratch.sb3'||result.encoding!=='base64'||typeof result.content!=='string')fail('Export response lacks native SB3 base64');
 if(result.content.length>11_184_812||result.content.length%4!==0||/[^A-Za-z0-9+/=]/.test(result.content))fail('Invalid or oversized export encoding');
 const padding=result.content.indexOf('=');
 if(padding!==-1 && (padding<result.content.length-2 || !/^={1,2}$/.test(result.content.slice(padding))))fail('Invalid export padding');
 const bytes=Buffer.from(result.content,'base64');
 if(!bytes.length||bytes.length>8*1024*1024||bytes.length!==result.bytes||bytes.toString('base64')!==result.content)fail('Export length/encoding mismatch');
 if(!bytes.subarray(0,4).equals(Buffer.from([0x50,0x4b,0x03,0x04])))fail('Export is not a ZIP-based SB3');
 if(!/^[a-f0-9]{64}$/.test(result.sha256??'')||createHash('sha256').update(bytes).digest('hex')!==result.sha256)fail('Export SHA256 mismatch');
 return bytes;
};

const MAX_METADATA_BYTES = 64 * 1024;
const SAMPLE = 128;
const KNOWN_WARNINGS = new Set([
 'SB3 may contain project-authored credentials, URLs and executable code. Treat as private untrusted content.',
 'Export does not run code, install/approve extensions or guarantee remote references work offline.',
 'Cancellation discards output but cannot interrupt JSZip CPU work or undo existing VM asset hydration.',
 'Remote references preserved, not fetched or listed in metadata.',
 'Some asset references lack embedded bytes; inspect missingAssets.'
]);
const count = value => {
 if (!Number.isSafeInteger(value) || value < 0) fail('Invalid export metadata count');
 return value;
};
const boolean = value => {
 if (typeof value !== 'boolean') fail('Invalid export metadata boolean');
 return value;
};
const label = value => {
 if (typeof value !== 'string' || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) fail('Invalid export metadata label');
 return value.replace(/(?:https?:|wss?:)\/\/[^\s"']+/gi, '[remote reference]');
};
const nullableLabel = value => value === null ? null : label(value);
const positive = value => {
 if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) fail('Invalid export metadata setting');
 return value;
};
const exact = expected => value => {
 if (value !== expected) fail('Invalid export metadata verification');
 return expected;
};
const list = validate => value => {
 if (!Array.isArray(value) || value.length > SAMPLE) fail('Invalid or oversized export metadata array');
 return value.map(validate);
};
/** Copy only known structural fields, never arbitrary remote aliases or nested objects. */
const record = schema => value => {
 if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Invalid export metadata record');
 const output = {};
 for (const [key, validate] of Object.entries(schema)) {
  if (!Object.hasOwn(value, key)) fail(`Export metadata lacks ${key}`);
  output[key] = validate(value[key]);
 }
 return output;
};
const manifestCounts = Object.fromEntries([
 'sceneCount', 'targetCount', 'spriteCount', 'pageCount', 'storedBlockCount', 'primitiveInputCount',
 'opcodeCount', 'extensionCount', 'rigTargetCount', 'rigObjectCount', 'libraryEntryCount', 'libraryFolderCount',
 'assetFileCount', 'assetBytes', 'referencedAssetCount', 'missingAssetCount', 'remoteReferenceCount'
].map(key => [key, count]));
const validateManifest = record({
 verifiedFrom: exact('sb3/project.json-and-assets'), verification: exact('archive-structure'), ...manifestCounts,
 opcodes: list(record({opcode: label, count})), extensions: list(label),
 scenes: list(record({id: nullableLabel, name: label, targetCount: count, pageCount: count})),
 targets: list(record({id: nullableLabel, name: label, sceneId: nullableLabel, isStage: boolean,
  pageCount: count, storedBlockCount: count, rig: boolean})),
 missingAssets: list(label), settings: record({framerate: value => {
   if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 250) fail('Invalid export framerate');
   return value;
  }, width: positive, height: positive}),
 truncated: record({scenes: boolean, targets: boolean, opcodes: boolean, extensions: boolean, missingAssets: boolean})
});
const hash = value => {
 if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail('Invalid export metadata SHA256');
 return value;
};
const metadataOf = (result, destination) => {
 const metadata = {mime: 'application/x.scratch.sb3', encoding: 'base64', bytes: result.bytes, sha256: result.sha256};
 if (Object.hasOwn(result, 'projectJsonSha256')) metadata.projectJsonSha256 = hash(result.projectJsonSha256);
 if (Object.hasOwn(result, 'generation')) {
  if (typeof result.generation !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(result.generation)) fail('Invalid export generation');
  metadata.generation = result.generation;
 }
 if (Object.hasOwn(result, 'manifest')) metadata.manifest = validateManifest(result.manifest);
 if (Object.hasOwn(result, 'warnings')) {
  if (!Array.isArray(result.warnings) || result.warnings.length > KNOWN_WARNINGS.size ||
   result.warnings.some(value => !KNOWN_WARNINGS.has(value))) fail('Invalid export warnings');
  metadata.warnings = [...result.warnings];
 }
 // Destination is authoritative and last; remote path/content/aliases never enter this object.
 const output = {...metadata, path: destination};
 if (Buffer.byteLength(JSON.stringify(output), 'utf8') > MAX_METADATA_BYTES) fail('Export metadata exceeds output budget');
 return output;
};
const sameFile = (left, right) => left.isFile() && right.isFile() && left.dev === right.dev && left.ino === right.ino;
/** Publish complete fsynced bytes without overwrite. Requires same-directory hard links; never falls back to rename.
 * fsImpl is injectable for failure/race tests. On failure cleanup unlinks only the temp inode we exclusively created.
 * No destination is opened before publication; pre-existing files and symlinks always fail with EEXIST. */
export const writeProjectOutput = (result, destination, fsImpl = fs) => {
 const bytes = decodeProjectOutput(result, destination);
 const output = metadataOf(result, destination); // Validate all printable metadata before opening any file.
 const target = path.resolve(destination);
 const temporary = path.join(path.dirname(target), `.gandi-export-${randomBytes(16).toString('hex')}.tmp`);
 let descriptor, identity, primaryError, published = false;
 try {
  descriptor = fsImpl.openSync(temporary, 'wx', 0o600);
  identity = fsImpl.fstatSync(descriptor, {bigint: true});
  if (!identity.isFile()) fail('Export temporary is not a regular file');
  let offset = 0;
  while (offset < bytes.length) {
   const written = fsImpl.writeSync(descriptor, bytes, offset, bytes.length - offset, null);
   if (!Number.isSafeInteger(written) || written <= 0 || written > bytes.length - offset) fail('Incomplete export temporary write');
   offset += written;
  }
  fsImpl.fsyncSync(descriptor);
  if (!sameFile(identity, fsImpl.fstatSync(descriptor, {bigint: true}))) fail('Export temporary identity changed');
  const closing = descriptor; descriptor = undefined;
  fsImpl.closeSync(closing);
  const current = fsImpl.lstatSync(temporary, {bigint: true});
  if (!sameFile(identity, current) || current.size !== BigInt(bytes.length)) fail('Export temporary was replaced or truncated');
  fsImpl.linkSync(temporary, target); // Atomic no-overwrite name publication, including racing writers.
  published = true;
 } catch (error) {
  primaryError = error;
 } finally {
  if (descriptor !== undefined) {
   const closing = descriptor; descriptor = undefined;
   try { fsImpl.closeSync(closing); } catch (error) { primaryError ??= error; }
  }
  if (identity) {
   try {
    const current = fsImpl.lstatSync(temporary, {bigint: true});
    if (sameFile(identity, current)) fsImpl.unlinkSync(temporary);
   } catch (error) {
    if (error.code !== 'ENOENT' && !published) primaryError ??= error;
   }
  }
 }
 if (primaryError) throw primaryError;
 return output;
};
