import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const makeVM=require(path.resolve('../vm/test/fixtures/make-test-vm'));
const vm=makeVM();
const validatePath=require.resolve(path.resolve('../vm/src/third-party/scratch-parser'));
const realValidate=require(validatePath);
let release;
require.cache[validatePath].exports=(...args)=>{release=()=>realValidate(...args);};
try {
 const pending=vm.loadProject(fs.readFileSync('../vm/test/fixtures/default.sb3'));
 assert(release);const token=vm._projectProcessingUniqueId;vm.clear();assert.notEqual(vm._projectProcessingUniqueId,token);
 release();await assert.rejects(pending,/superseded/);assert.equal(vm.runtime.targets.length,0,'Clear supersedes delayed parser without old targets resurrecting');
 require.cache[validatePath].exports=realValidate;
 await vm.loadProject(fs.readFileSync('../vm/test/fixtures/default.sb3'));
 assert(vm.runtime.targets.length>0,'Internal clear preserves current load token');
 console.log('VM clear fences delayed validation; current load internal clear remains valid');
} finally {require.cache[validatePath].exports=realValidate;vm.quit();}
