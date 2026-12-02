import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = new URL('../src/agent/testSuite.ts', import.meta.url);
const contract = new URL('../../cli/lib/tool-contract.mjs', import.meta.url).href;
const compiled = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}
}).outputText.replace('../../../cli/lib/tool-contract.mjs', contract)
    .replace('./assertionSyntax', new URL('../src/agent/assertionSyntax.ts', import.meta.url).href);
const {parseTestSuite, validateTestSuite, executeTestSuite, TEST_SUITE_LIMITS} =
    await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
test('uncaught page errors and unhandled rejections cannot be hidden by passing assertions or disabled evidence', async () => {
    for (const section of ['logs', 'run']) {
        const data = suite(); data.evidence = {logs: false, state: false};
        const h = harness(section === 'logs' ? {logs: () => ({...loaded, runtimeErrors: [], pageErrors: [{message: 'uncaught'}]})} :
            {run: ({options}) => ({frames: options.frames, runtimeErrors: [], pageErrors: ['unhandled rejection']}),
                assert: ({expressions}) => ({...loaded, passed: expressions.length, failed: 0,
                    results: expressions.map(expression => ({expression, pass: true, actual: 2}))})});
        const report = await executeTestSuite(data, h.deps);
        assert.equal(report.ok, false); assert.equal(report.failed, 1);
        assert(report.cases[0].failureReasons.includes('page_errors'));
        assert(report.cases[0].evidence.logs);
    }
});
const suite = (cases = 1) => ({version: 1, name: 'Smoke', cases: Array.from({length: cases}, (_, i) =>
    ({name: `case-${i}`, run: {frames: 2}, checks: ['score == 2']}))});
const loaded = {runner: 'background', status: 'loaded', stale: false};
const harness = (overrides = {}) => {
    const abort = new AbortController();
    const runners = [], calls = [];
    let checks = 0;
    const deps = {signal: abort.signal, projectStamp: 'frozen-revision', check() {checks++; overrides.check?.(checks);},
        createCaseRunner() {
            let score = 0, disposed = false;
            const id = runners.length;
            const runner = {
                async run(options, operation) {
                    calls.push([id, 'run']); operation.check();
                    assert.equal(disposed, false); assert.equal(options.greenFlag, true); assert.equal(options.sampleEvery, 0);
                    if (overrides.run) return overrides.run({id, options, operation, runner});
                    score += options.frames;
                    return {frames: options.frames, framesStepped: options.frames, skinsReady: true, state: {score}, runtimeErrors: []};
                },
                async assert(expressions) {
                    calls.push([id, 'assert']);
                    if (overrides.assert) return overrides.assert({id, expressions, runner, abort});
                    const results = expressions.map(expression => ({expression, pass: score === 2, actual: score}));
                    return {...loaded, evaluated: true, passed: results.filter(r => r.pass).length,
                        failed: results.filter(r => !r.pass).length, results};
                },
                async readLogs(query, operation) {
                    calls.push([id, 'logs']); operation.check(); assert.equal(query.limit, 50);
                    return overrides.logs ? overrides.logs({id, runner, abort}) : {...loaded, runtimeErrors: [], pageErrors: []};
                },
                async readState(query) {
                    calls.push([id, 'state']);
                    return overrides.state ? overrides.state({id, runner, abort, query}) : {...loaded, variables: {score}};
                },
                dispose(reason) {disposed = true; calls.push([id, 'dispose', reason]);},
                get disposed() {return disposed;}
            };
            runners.push(runner);
            return runner;
        }};
    return {deps, abort, runners, calls};
};
const execute = (input = suite(), overrides = {}) => {
    const h = harness(overrides);
    return executeTestSuite(input, h.deps).then(result => ({result, ...h}));
};

test('strict JSON schema, defaults, and shared nested run validation', () => {
    const parsed = parseTestSuite(JSON.stringify(suite()));
    assert.equal(parsed.cases[0].run.greenFlag, true); assert.equal(parsed.cases[0].run.sampleEvery, 0);
    assert.equal(suite().cases[0].run.greenFlag, undefined, 'validation copies instead of mutating');
    const mutations = [s => {s.extra = 1;}, s => {s.cases[0].unknown = 1;}, s => {s.cases[0].run.stopAfter = false;},
        s => {s.cases[0].run.runner = 'host-stage';}, s => {s.cases[0].run.probe = 2;},
        s => {s.cases[0].run.read = {wat: []};}, s => {s.cases[0].run.inputs = [{frame: 0, mouse: {x: 0, y: 0, unknown: true}}];},
        s => {s.cases[0].run.setup = [{sprites: {Cat: {unknown: 1}}}];}, s => {s.evidence = {images: true};},
        s => {s.evidence = {state: 'yes'};}, s => {s.cases[0].checks = [];}, s => {s.cases[0].checks = ['x'.repeat(257)];},
        s => {s.cases[0].run.frames = 0;}, s => {s.cases[0].run.frames = 3601;}, s => {delete s.cases[0].run.frames;},
        s => {s.cases[0].run.frames = 1.5;}, s => {s.cases[0].run.frames = '2';}, s => {s.name = ' ';},
        s => {s.cases = [];}, s => {s.cases[0].checks = Array(51).fill('x == 1');},
        s => {s.cases[0].run.inputs = [{frame: 2, key: 'space'}];}, s => {s.cases[0].run.setup = [{frame: 2}];}];
    for (const mutate of mutations) {const input = suite(); mutate(input); assert.throws(() => validateTestSuite(input));}
    for (const content of ['{} trailing', '{"version":1,}', '// comment\n{}', 'null', '[]']) assert.throws(() => parseTestSuite(content));
    assert.throws(() => parseTestSuite(JSON.stringify({...suite(), name: '字'.repeat(100000)})), /256 KiB/);
    const cycle = suite(); cycle.self = cycle; assert.throws(() => validateTestSuite(cycle), /cycle/);
    const getter = suite(); Object.defineProperty(getter, 'evil', {enumerable: true, get() {throw Error('getter ran');}});
    assert.throws(() => validateTestSuite(getter), /accessors/);
    const hook = suite(); Object.defineProperty(hook, 'toJSON', {value() {throw Error('hook ran');}});
    assert.throws(() => validateTestSuite(hook), /serialization hooks/);
    const sparse = suite(); sparse.cases = Array(100000000);
    assert.throws(() => validateTestSuite(sparse), /array is too large/);
});

test('aggregate limits, unique names, request/sample bounds', () => {
    const full = suite(2); full.cases.forEach(c => {c.run.frames = 3600;});
    assert.equal(validateTestSuite(full).cases.length, 2);
    full.cases.push({...full.cases[0], name: 'third'}); assert.throws(() => validateTestSuite(full), /7200/);
    const dup = suite(2); dup.cases[1].name = dup.cases[0].name; assert.throws(() => validateTestSuite(dup), /Duplicate/);
    assert.throws(() => validateTestSuite(suite(21)), /1..20/);
    const sample = suite(); sample.cases[0].run = {frames: 101, sampleEvery: 1};
    assert.throws(() => validateTestSuite(sample), /100 trajectory/);
    sample.cases[0].run.sampleEvery = 2; assert.doesNotThrow(() => validateTestSuite(sample));
    sample.cases[0].run.inputs = Array.from({length: 1001}, () => ({frame: 0}));
    assert.throws(() => validateTestSuite(sample), /1000/);
    sample.cases[0].run.inputs = []; sample.cases[0].run.setup = Array(51).fill({});
    assert.throws(() => validateTestSuite(sample));
});

test('each case starts with fresh memory and no external stage calls', async () => {
    const {result, runners, calls} = await execute(suite(3));
    assert.equal(result.ok, true); assert.equal(result.complete, true); assert.equal(result.valid, true);
    assert.equal(result.passed, 3); assert.equal(result.projectStamp, 'frozen-revision');
    assert.equal(runners.length, 3); assert.ok(runners.every(r => r.disposed));
    assert.deepEqual(calls.map(c => c[1]), Array(3).fill(['run', 'assert', 'logs', 'state', 'dispose']).flat());
    assert.ok(result.warnings.some(w => w.includes('RNG')));
});

test('a factory cannot reuse the same stage object across cases', async () => {
    const h = harness(); const create = h.deps.createCaseRunner;
    let reused;
    h.deps.createCaseRunner = () => reused ??= create();
    const result = await executeTestSuite(suite(2), h.deps);
    assert.equal(result.passed, 1); assert.equal(result.errors, 1);
    assert.equal(result.cases[1].error.code, 'E_TEST_ISOLATION');
    assert.equal(h.calls.filter(c => c[1] === 'run').length, 1);
});

test('case filter validation happens before factory and nonselected cases are skipped', async () => {
    const h = harness(); h.deps.caseNames = ['case-1'];
    const result = await executeTestSuite(suite(3), h.deps);
    assert.equal(result.passed, 1); assert.equal(result.skipped, 2); assert.equal(h.runners.length, 1);
    for (const names of [[], ['missing'], ['case-0', 'case-0']]) {
        const h = harness(); h.deps.caseNames = names;
        await assert.rejects(executeTestSuite(suite(), h.deps)); assert.equal(h.runners.length, 0);
    }
});

test('ordinary case exceptions continue in a new independent case', async () => {
    const {result, runners} = await execute(suite(2), {run({id, options}) {
        if (id === 0) throw Error('broken script');
        return {frames: options.frames, skinsReady: true, runtimeErrors: []};
    }, assert({expressions}) {return {...loaded, passed: expressions.length, failed: 0,
        results: expressions.map(expression => ({expression, pass: true, actual: 2}))};}});
    assert.equal(result.errors, 1); assert.equal(result.passed, 1); assert.equal(result.ok, false);
    assert.match(result.cases[0].error.message, /broken script/); assert.ok(runners.every(r => r.disposed));
    assert.ok(result.cases[0].evidence.logs); assert.ok(result.cases[0].evidence.state);
});

test('failed checks, until timeout, runtime logs and incomplete frames cannot go green', async () => {
    const assertionFailure = await execute(suite(), {assert({expressions}) {return {...loaded, passed: 0, failed: 1,
        results: [{expression: expressions[0], pass: false, actual: 0}]};}});
    assert.equal(assertionFailure.result.failed, 1);
    const input = suite(); input.cases[0].run.until = ['ready == true'];
    const until = await execute(input, {run: async () => ({frames: 2, conditionMet: false, stopReason: 'frame_limit'})});
    assert.equal(until.result.failed, 1); assert.ok(until.result.cases[0].failureReasons.includes('until_not_satisfied'));
    const runtime = await execute(suite(), {logs: async () => ({...loaded, runtimeErrors: [{message: 'script failed'}]})});
    assert.equal(runtime.result.failed, 1); assert.equal(runtime.result.ok, false);
    const incomplete = await execute(suite(), {run: async () => ({frames: 1})});
    assert.equal(incomplete.result.failed, 1);
});

test('until success needs matching evaluated until results, not only a boolean', async () => {
    const input = suite(); input.cases[0].run.until = ['ready == true'];
    const passed = () => ({...loaded, passed: 1, failed: 0, results: [{expression: 'score == 2', pass: true}]});
    for (const untilResults of [undefined, [], [{expression: 'ready == true', pass: false}]]) {
        const {result} = await execute(input, {run: async () => ({frames: 1, conditionMet: true, stopReason: 'condition', untilResults}), assert: passed});
        assert.equal(result.failed, 1);
    }
    const {result} = await execute(input, {run: async () => ({frames: 1, conditionMet: true, stopReason: 'condition',
        untilResults: [{expression: 'ready == true', pass: true}]}), assert: passed});
    assert.equal(result.passed, 1);
});

test('empty, stale, unloaded, mismatched and invalid assertion replies never pass', async () => {
    const replies = [
        {...loaded, passed: 0, failed: 0, results: []},
        {...loaded, status: 'stale', passed: 1, failed: 0, results: [{expression: 'score == 2', pass: true}]},
        {...loaded, runner: 'host-stage', passed: 1, failed: 0, results: [{expression: 'score == 2', pass: true}]},
        {...loaded, evaluated: false, passed: 1, failed: 0, results: [{expression: 'score == 2', pass: true}]},
        {...loaded, passed: 1, failed: 0, results: [{expression: 'wrong', pass: true}]},
        {...loaded, passed: 1, failed: 0, results: [{expression: 'score == 2', pass: 'true'}]},
        {...loaded, passed: 1, failed: 0, results: [{expression: 'score == 2', pass: true, error: 'missing variable'}]},
        {...loaded, passed: 0, failed: 1, results: [{expression: 'score == 2', pass: true}]},
        {passed: 1, failed: 0, results: [{expression: 'score == 2', pass: true}]}
    ];
    for (const reply of replies) {
        const {result} = await execute(suite(), {assert: async () => reply});
        assert.equal(result.passed, 0); assert.equal(result.errors, 1); assert.equal(result.ok, false);
    }
    const {result} = await execute(suite(), {logs: async () => ({...loaded, status: 'not-loaded', runtimeErrors: []})});
    assert.equal(result.errors, 1);
});

test('permission/project change errors propagate instead of continuing', async () => {
    for (const code of ['E_PERM', 'E_PROJECT_CHANGED', 'E_CANCELLED', 'E_APPROVAL_DENIED']) {
        const h = harness({run() {throw Object.assign(Error('guard failed'), {code});}});
        await assert.rejects(executeTestSuite(suite(2), h.deps), error => error.code === code);
        assert.equal(h.runners.length, 1); assert.ok(h.runners[0].disposed);
    }
});

test('abort after each readonly await disposes immediately and cannot yield a pass', async () => {
    for (const phase of ['assert', 'logs', 'state']) {
        const overrides = {[phase]: async ({abort, expressions, runner}) => {
            abort.abort('cancel now'); assert.equal(runner.disposed, true);
            return phase === 'assert' ? {...loaded, passed: 1, failed: 0,
                results: [{expression: expressions[0], pass: true}]} : {...loaded, runtimeErrors: []};
        }};
        const h = harness(overrides);
        await assert.rejects(executeTestSuite(suite(2), h.deps), error => error.code === 'E_CANCELLED');
        assert.equal(h.runners.length, 1); assert.equal(h.runners[0].disposed, true);
    }
    const h = harness(); h.abort.abort();
    await assert.rejects(executeTestSuite(suite(), h.deps), error => error.code === 'E_CANCELLED');
    assert.equal(h.runners.length, 0);
});

test('abort races hung workers, observes late rejection, prevents later work', async () => {
    let rejectLate;
    const h = harness({run: () => new Promise((_resolve, reject) => {rejectLate = reject;})});
    const pending = executeTestSuite(suite(2), h.deps);
    await new Promise(resolve => setImmediate(resolve));
    h.abort.abort();
    await assert.rejects(pending, error => error.code === 'E_CANCELLED');
    assert.ok(h.runners[0].disposed); assert.equal(h.runners.length, 1);
    rejectLate(Error('late worker failure')); await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(h.calls.map(c => c[1]), ['run', 'dispose']);
});

test('90s linked budget races a hung runner and disposes it', async () => {
    const original = globalThis.setTimeout;
    let expire;
    globalThis.setTimeout = (fn, ms, ...args) => ms === TEST_SUITE_LIMITS.wallMs ?
        (expire = fn, original(() => {}, 100000)) : original(fn, ms, ...args);
    try {
        const h = harness({run: () => new Promise(() => {})});
        const pending = executeTestSuite(suite(2), h.deps);
        await new Promise(resolve => setImmediate(resolve)); expire();
        await assert.rejects(pending, error => error.code === 'E_TEST_TIMEOUT');
        assert.equal(h.runners.length, 1); assert.ok(h.runners[0].disposed);
    } finally {globalThis.setTimeout = original;}
});

test('guard checked after readonly await and before next factory', async () => {
    let changed = false;
    const h = harness({state: async () => {changed = true; return {...loaded, score: 2};},
        check() {if (changed) throw Object.assign(Error('revision changed'), {code: 'E_PROJECT_CHANGED'});}});
    await assert.rejects(executeTestSuite(suite(2), h.deps), error => error.code === 'E_PROJECT_CHANGED');
    assert.equal(h.runners.length, 1); assert.ok(h.runners[0].disposed);
});

test('bounded evidence safely truncates huge lists/strings, cycles and accessors before serialization', async () => {
    const enormous = '字'.repeat(2 * 1024 * 1024);
    const circular = {value: enormous}; circular.self = circular;
    Object.defineProperty(circular, 'getter', {enumerable: true, get() {throw Error('must not execute');}});
    const input = suite(20); input.cases.forEach(c => {c.run.frames = 1;});
    const {result} = await execute(input, {
        run: async () => ({frames: 1, samples: [{value: enormous}]}),
        assert: async ({expressions}) => ({...loaded, passed: 1, failed: 0, results: [{expression: expressions[0], pass: true, actual: enormous}]}),
        logs: async () => ({...loaded, runtimeErrors: [], data: circular}),
        state: async () => ({...loaded, lists: {big: Array(10000).fill(enormous)}, circular})
    });
    assert.equal(result.passed, 20);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < TEST_SUITE_LIMITS.resultBytes);
    for (const entry of result.cases) {
        assert.ok(entry.evidence.state.truncated); assert.ok(entry.evidence.logs.truncated); assert.ok(entry.assertions.truncated);
        assert.ok(Buffer.byteLength(JSON.stringify(entry)) < TEST_SUITE_LIMITS.caseBytes);
        assert.ok(Buffer.byteLength(JSON.stringify(entry.evidence.state)) < TEST_SUITE_LIMITS.evidenceBytes);
    }
});

test('successful optional evidence can be omitted but runtime diagnostics still decide verdict', async () => {
    const input = suite(); input.evidence = {state: false, logs: false};
    const {result, calls} = await execute(input);
    assert.equal(result.ok, true); assert.equal(result.cases[0].evidence.state, undefined);
    assert.equal(result.cases[0].evidence.logs, undefined); assert.ok(calls.some(c => c[1] === 'logs'));
    const failure = await execute(input, {logs: async () => ({...loaded, runtimeErrors: [{message: 'bad'}]})});
    assert.equal(failure.result.failed, 1); assert.ok(failure.result.cases[0].evidence.state); assert.ok(failure.result.cases[0].evidence.logs);
});
