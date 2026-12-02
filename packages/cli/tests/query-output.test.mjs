import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateToolArgs, requiresBinding} from '../lib/tool-contract.mjs';
import {guides} from '../lib/guides.mjs';
test('ranged read schema validates strict bounds and remains readonly',()=>{
 assert.deepEqual(validateToolArgs('read_file',{ref:'p',offset:2,limit:20}),{ref:'p',offset:2,limit:20});
 assert.equal(requiresBinding('read_file',{ref:'p',offset:2}),false);
 for(const args of [{ref:'p',offset:0},{ref:'p',limit:2001},{ref:'p',limit:1.5},{ref:'p',line:2}])assert.throws(()=>validateToolArgs('read_file',args),e=>e.code==='E_ARGS');
});
test('static DSL grammar topics are discoverable before pairing without inventing installed schema',()=>{
 for(const topic of ['syntax','procedures','frames','comments']){assert.ok(guides[topic]);assert.match(guides[topic],/offline/i);assert.match(guides[topic],/paired|schema|query/i);}
 assert.match(guides.syntax,/control\.start_as_clone/);assert.match(guides.syntax,/NOT an alias/);
});
