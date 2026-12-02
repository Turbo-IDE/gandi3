import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
const require = createRequire(import.meta.url);
const output = await build({entryPoints: [fileURLToPath(new URL('./printTransport.ts', import.meta.url)),
    fileURLToPath(new URL('../dsl/segmentPrint.ts', import.meta.url))], bundle: true, platform: 'node', format: 'cjs',
    outdir: 'unused', write: false, logLevel: 'silent'});
const load = name => {const module = {exports: {}}; vm.runInThisContext(`(function(module,exports,require){${output.outputFiles.find(f => f.path.endsWith(name + '.js')).text}\n})`)(module,module.exports,require); return module.exports;};
const {preparePrintTransport} = load('printTransport');
const {printPage} = load('segmentPrint');
const block = (id, opcode, mutation) => ({id, opcode, inputs: {}, fields: {}, shadow: false, topLevel: true, mutation});
const proto = (id, proccode, returntype, isreporter) => block(id, 'procedures_prototype', {proccode, returntype, isreporter});
const page = () => ({blocks: {}, schema: {}, context: {stage: [{id:'v',name:'list',type:'list',value:[1,2]}]},
    compile: {variables: {large: 'x'.repeat(10000)}, procedureBlocks: {}}});

test('enumerable symbol accessors are not invoked before native clone', () => {
    const source = page();
    const options = {positions: false};
    let reads = 0;
    Object.defineProperty(options, Symbol('metadata'), {enumerable: true, get() {
        reads++; throw new Error('symbol getter unexpectedly evaluated');
    }});
    const baseline = structuredClone({source, options});
    const wire = preparePrintTransport(source, options);
    assert.equal(wire.source, source);
    assert.equal(wire.options, options);
    assert.deepEqual(structuredClone(wire), baseline);
    assert.equal(reads, 0);
});

test('only private transport removes compiler data; page and all option data survive', () => {
    const source = page(), options = {positions:false, namedExtensions:true, sceneMenus:{a:'b'}, only:[], sugar:false};
    const wire = preparePrintTransport(source, options);
    assert.equal(wire.source.blocks, source.blocks); assert.equal(wire.source.schema, source.schema);
    assert.equal(wire.source.context, source.context); assert.equal(wire.source.compile, undefined);
    for (const key of Object.keys(options)) assert.equal(wire.options[key], options[key]);
    assert.equal(source.compile.variables.large.length, 10000);
});

test('prototype order, raw metadata and fallback values are preserved', () => {
    const source = page();
    const procedures = {z:proto('z','duplicate','boolean'), '2':proto('2','duplicate',null,'true'),
        ignored:block('i','motion_movesteps'), last:proto('last','fallback',undefined,true)};
    const wire = preparePrintTransport(source,{procedures});
    assert.deepEqual(Object.keys(wire.options.procedures),['2','z','last']);
    for (const id of ['2','z','last']) assert.deepEqual(wire.options.procedures[id].mutation, procedures[id].mutation);
});

test('structured-cloned whole printer result agrees for local precedence and return type fallbacks', () => {
    for (const local of [false,true]) for (const returntype of ['boolean','string','none',undefined,null,''])
    for (const isreporter of [true,'true',false,'false',undefined]) {
        const source = page();
        source.blocks = {hat:{...block('hat','event_whenflagclicked'),next:'if'},
            if:{...block('if','control_if'),parent:'hat',topLevel:false,inputs:{CONDITION:{name:'CONDITION',block:'call',shadow:null}}},
            call:{...block('call','procedures_call_with_return',{proccode:'predicate'}),parent:'if',topLevel:false}};
        if(local) source.blocks.local = proto('local','predicate','boolean');
        const options={procedures:{external:proto('external','predicate',returntype,isreporter)},positions:false};
        const old=structuredClone({source,options}), wire=structuredClone(preparePrintTransport(source,options));
        assert.deepEqual(printPage(wire.source,wire.options),printPage(old.source,old.options));
    }
});

test('same page procedure alias retained and mutation after earlier call not cached', () => {
    const source=page(); source.blocks={p:proto('p','test','boolean')};
    assert.equal(preparePrintTransport(source,{procedures:source.blocks}).options.procedures,source.blocks);
    const options={procedures:{p:proto('p','test','boolean')}};
    preparePrintTransport(source,options); options.procedures.p.mutation.returntype='string';
    assert.equal(preparePrintTransport(source,options).options.procedures.p.mutation.returntype,'string');
});

test('getters, custom prototypes and object coercions fall back without invoking getters/toJSON', () => {
    const source=page(); let reads=0;
    const options={procedures:{get p(){reads++;return proto('p','x','boolean');}}};
    assert.equal(preparePrintTransport(source,options).source,source); assert.equal(reads,0);
    const irrelevant=block('i','motion_movesteps');
    Object.defineProperty(irrelevant,'extra',{enumerable:true,get(){reads++;return 1;}});
    assert.equal(preparePrintTransport(source,{procedures:{irrelevant}}).source,source); assert.equal(reads,0);
    for (const p of [Object.assign(Object.create({opcode:'procedures_prototype'}),proto('p','x','boolean')),
        proto('p',{toJSON(){throw Error('must not run');}},'boolean')]) {
        assert.equal(preparePrintTransport(source,{procedures:{p}}).source,source);
    }
});

if (process.env.PRINT_TRANSPORT_CORPUS) {
    const fs=await import('node:fs'); const JSZip=createRequire(new URL('../../../vm/package.json',import.meta.url))('jszip');
    const zip=await JSZip.loadAsync(fs.readFileSync(process.env.PRINT_TRANSPORT_CORPUS));
    const project=JSON.parse(await zip.file('project.json').async('string'));
    const {performance}=await import('node:perf_hooks'); const {serialize}=await import('node:v8');
    // Native sb3 block tuples are expanded using the actual VM deserializer below.
    const deserialize=require('../../../vm/src/serialization/sb3');
    for (const target of project.targets) deserialize.deserializeBlocks(target.blocks);
    const all=project.targets.flatMap(t=>Object.entries(t.blocks??{}));
    const target=project.targets.find(t=>t.name==='DATA') ?? project.targets.reduce((a,b)=>Object.keys(a.blocks??{}).length>Object.keys(b.blocks??{}).length?a:b);
    const contextBuild=await build({entryPoints:[fileURLToPath(new URL('../dsl/procedureContext.ts',import.meta.url))],bundle:true,platform:'node',format:'cjs',write:false});
    const contextModule={exports:{}}; new Function('module','exports',contextBuild.outputFiles[0].text)(contextModule,contextModule.exports);
    const owners=project.targets.map(t=>({blocks:{_blocks:t.blocks}}));
    const procedures=contextModule.exports.procedureContext(owners[project.targets.indexOf(target)],owners);
    const source={blocks:target.blocks,comments:target.comments,frames:target.frames,schema:{},context:{},
        compile:{procedureBlocks:procedures,variables:{},broadcasts:{}}};
    const options={procedures:source.compile.procedureBlocks,positions:false};
    const baseline={source,options}; let wire;
    const measure=(fn,n=15)=>{const values=[];for(let i=0;i<n;i++){const t=performance.now();fn();values.push(performance.now()-t);} values.sort((a,b)=>a-b);return {median:values[Math.floor(n/2)],min:values[0],max:values.at(-1)};};
    wire=preparePrintTransport(source,options);
    const {Worker}=await import('node:worker_threads');
    const workerCode=`const {parentPort}=require('node:worker_threads');parentPort.on('message', data => parentPort.postMessage(Object.keys(data.source.blocks).length));`;
    const fresh=async payload=>{const worker=new Worker(workerCode,{eval:true});const start=performance.now();
        await new Promise((resolve,reject)=>{worker.once('message',resolve);worker.once('error',reject);worker.postMessage(payload);});
        const elapsed=performance.now()-start;await worker.terminate();return elapsed;};
    const freshBefore=[],freshAfter=[];
    for(let i=0;i<7;i++){freshBefore.push(await fresh(baseline));const start=performance.now();const prepared=preparePrintTransport(source,options);const buildMs=performance.now()-start;freshAfter.push(buildMs+await fresh(prepared));}
    console.log(JSON.stringify({target:target.name,blocks:Object.keys(target.blocks).length,all:all.length,procedureBlocks:Object.keys(procedures).length,
        freshBefore,freshAfter,
        bytes:{before:serialize(baseline).length,after:serialize(wire).length},
        build:measure(()=>preparePrintTransport(source,options)),
        cloneBefore:measure(()=>structuredClone(baseline)),
        buildAndCloneAfter:measure(()=>structuredClone(preparePrintTransport(source,options)))},null,2));
}
