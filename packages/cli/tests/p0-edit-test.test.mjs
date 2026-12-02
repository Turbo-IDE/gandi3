import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {toolDescriptors, toolContract, validateToolArgs, isReadonlyTool, requiresBinding, timeoutFor} from '../lib/tool-contract.mjs';
import {guides} from '../lib/guides.mjs';
import {assertExactToolNames} from './tool-names.mjs';

const bin = fileURLToPath(new URL('../bin/gandi.mjs', import.meta.url));
const edits = [{oldText: 'score = 0', newText: 'score = 1'}];
const editArgs = {ref: '/hero/main.js', baseRev: 'source-rev', edits};
const suite = JSON.stringify({version: 1, name: 'Smoke', cases: [
    {name: 'initial-score', run: {frames: 1, read: {variables: ['score']}}, checks: ['score == 0']}
]});
const badArgs = (name, args) => assert.throws(() => validateToolArgs(name, args), error => error.code === 'E_ARGS');
const invoke = (args, env, input) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {env: {...process.env, ...env}});
    let stdout = ''; let stderr = '';
    child.stdout.on('data', value => { stdout += value; });
    child.stderr.on('data', value => { stderr += value; });
    child.once('error', reject);
    const timer = setTimeout(() => { child.kill(); reject(new Error(`CLI timed out: ${args[0]}`)); }, 15000);
    child.once('close', code => {
        clearTimeout(timer);
        resolve({code, stdout, stderr, result: stdout.trim() && !args.includes('--help') ? JSON.parse(stdout) : undefined,
            error: stderr.trim() ? JSON.parse(stderr).error : undefined});
    });
    child.stdin.end(input);
});
const fixture = async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-p0-edit-test-'));
    const calls = [];
    const code = 'a'.repeat(48); // local synthetic fixture credential, never a service credential
    fs.writeFileSync(path.join(home, 'cli-pairing.json'), JSON.stringify({code}));
    let result;
    const server = createServer(async (request, response) => {
        assert.equal(request.url, '/call');
        assert.equal(request.headers.authorization, `Bearer ${code}`);
        let text = '';
        for await (const chunk of request) text += chunk;
        const body = JSON.parse(text);
        calls.push(body);
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ok: true, result: result ?? {method: body.method, args: body.args}}));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const endpoint = `http://127.0.0.1:${server.address().port}`;
    const env = {GANDI_CLI_HOME: home, GANDI_CLI_ENDPOINT: endpoint};
    return {
        home, calls, run: (args, input) => invoke(args, env, input),
        result: value => { result = value; },
        bind: () => fs.writeFileSync(path.join(home, 'cli-binding.json'), JSON.stringify({session: 'fixture-session', endpoint})),
        close: async () => {
            await new Promise(resolve => server.close(resolve));
            // home is the exact directory returned by mkdtempSync above, not a computed deletion target.
            fs.rmSync(home, {recursive: true, force: true});
        }
    };
};

test('four tools have strict schemas, separate readonly preview, execution binding and timeout', () => {
    assertExactToolNames(assert, toolDescriptors);
    for (const name of ['preview_edit', 'edit_file', 'validate_test_suite', 'run_test_suite']) {
        assert.equal(toolContract[name].inputSchema.additionalProperties, false);
        assert.deepEqual(toolContract[name].approval, []);
    }
    assert.equal(validateToolArgs('preview_edit', editArgs), editArgs);
    assert.equal(isReadonlyTool('preview_edit', editArgs), true);
    assert.equal(requiresBinding('preview_edit', editArgs), false);
    assert.deepEqual(toolContract.preview_edit.effects, ['read']);
    assert.deepEqual(toolContract.edit_file.effects, ['project-write']);
    assert.equal(requiresBinding('edit_file', editArgs), true);
    assert.equal(isReadonlyTool('validate_test_suite', {content: suite}), true);
    assert.equal(requiresBinding('run_test_suite', {ref: '/自动化/tests/Smoke.json', expectedRev: 'suite-rev'}), true);
    assert.deepEqual(toolContract.run_test_suite.effects, ['background-execution']);
    assert.equal(timeoutFor('run_test_suite'), 180000);
    assert.equal(validateToolArgs('list_files', {kind: 'test'}).kind, 'test');
    validateToolArgs('find_files', {kind: ['test', 'blocks']});
    validateToolArgs('search_files', {query: 'score', kind: 'test'});
});

test('edit bounds, unknown fields, undefined values and forged approvals fail closed', () => {
    for (const name of ['preview_edit', 'edit_file']) {
        for (const args of [{...editArgs, baseRev: undefined}, {...editArgs, baseRev: null}, {...editArgs, baseRev: ''},
            {baseRev: 'r', edits}, {...editArgs, edits: []}, {...editArgs, edits: Array(51).fill(edits[0])},
            {...editArgs, edits: [{oldText: '', newText: 'x'}]}, {...editArgs, edits: [{oldText: 'x'}]},
            {...editArgs, edits: [{oldText: 'x', newText: undefined}]},
            {...editArgs, edits: [{oldText: 'x', newText: '', replaceAll: 'true'}]},
            {...editArgs, edits: [{oldText: 'x', newText: '', unknown: true}]},
            {...editArgs, edits: [{oldText: 'x'.repeat(512 * 1024 + 1), newText: ''}]},
            {...editArgs, edits: [{oldText: 'x', newText: 'x'.repeat(512 * 1024 + 1)}]},
            {...editArgs, dryRun: true}, {...editArgs, approval: true}, {...editArgs, approved: true}]) badArgs(name, args);
        validateToolArgs(name, {...editArgs, edits: Array(50).fill({oldText: 'x'.repeat(512 * 1024), newText: '', replaceAll: true})});
        validateToolArgs(name, {...editArgs, edits: [{oldText: 'x', newText: 'x'.repeat(512 * 1024)}]});
    }
});

test('suite tool bounds and saved revisions reject malformed and privileged arguments', () => {
    validateToolArgs('validate_test_suite', {content: 'x'.repeat(256 * 1024)});
    for (const args of [{}, {content: undefined}, {content: ''}, {content: 'x'.repeat(256 * 1024 + 1)},
        {content: suite, approved: true}, {content: suite, execute: true}]) badArgs('validate_test_suite', args);
    const args = {ref: '/自动化/tests/Smoke.json', expectedRev: 'r'};
    validateToolArgs('run_test_suite', {...args, caseNames: Array(20).fill('x'.repeat(100))});
    for (const value of [{ref: args.ref}, {...args, expectedRev: undefined}, {...args, expectedRev: null},
        {...args, expectedRev: ''}, {...args, caseNames: []}, {...args, caseNames: Array(21).fill('x')},
        {...args, caseNames: ['']}, {...args, caseNames: ['x'.repeat(101)]},
        {...args, runner: 'host-stage'}, {...args, approval: true}, {...args, readonly: true}]) badArgs('run_test_suite', value);
});

test('CLI edit forwards exact preview/commit args and never overrides positional ref', async () => {
    const f = await fixture();
    try {
        const editsFile = path.join(f.home, 'edits.json');
        const argsFile = path.join(f.home, 'args.json');
        fs.writeFileSync(editsFile, JSON.stringify({edits}));
        fs.writeFileSync(argsFile, JSON.stringify({edits, baseRev: 'source-rev'}));
        let answer = await f.run(['edit', editArgs.ref, '--edits-file', editsFile, '--base-rev', 'source-rev', '--dry-run']);
        assert.equal(answer.code, 0, answer.stderr);
        assert.deepEqual(f.calls.at(-1), {method: 'preview_edit', args: editArgs});
        answer = await f.run(['edit', editArgs.ref, '--args-file', argsFile, '--dry-run']);
        assert.equal(answer.code, 0, answer.stderr);
        assert.deepEqual(f.calls.at(-1), {method: 'preview_edit', args: editArgs});
        const before = f.calls.length;
        answer = await f.run(['edit', editArgs.ref, '--args-file', argsFile]);
        assert.equal(answer.error.code, 'E_NOT_BOUND');
        assert.equal(f.calls.length, before);
        f.bind();
        answer = await f.run(['edit', editArgs.ref, '--json', JSON.stringify({edits, baseRev: 'source-rev'})]);
        assert.equal(answer.code, 0, answer.stderr);
        assert.deepEqual(f.calls.at(-1), {method: 'edit_file', args: editArgs, session: 'fixture-session'});
        const invalid = [
            ['edit', editArgs.ref, '--json', JSON.stringify({ref: editArgs.ref, edits, baseRev: 'r'})],
            ['edit', editArgs.ref, '--args-file', argsFile, '--base-rev', 'source-rev'],
            ['edit', editArgs.ref, '--edits-file', editsFile, '--json', '{}', '--base-rev', 'r'],
            ['edit', editArgs.ref, '--edits-file', editsFile, '--args-file', argsFile, '--base-rev', 'r'],
            ['edit', editArgs.ref, '--json', JSON.stringify({edits, baseRev: 'r', dryRun: true})],
            ['edit', editArgs.ref, '--json', JSON.stringify({edits, baseRev: 'r', approval: true})],
            ['edit', editArgs.ref, '--json', '{"edits":[]}','--base-rev', 'r'],
            ['edit', editArgs.ref, '--json', '{"edits":[{"oldText":"","newText":"x"}]}','--base-rev', 'r'],
            ['edit', editArgs.ref, '--json', JSON.stringify({edits, baseRev: null})],
            ['edit', editArgs.ref, '--dry-run', '--dry-run', '--args-file', argsFile]
        ];
        for (const args of invalid) {
            const count = f.calls.length;
            const value = await f.run(args);
            assert.equal(value.error.code, 'E_ARGS', JSON.stringify(args));
            assert.equal(f.calls.length, count);
        }
        answer = await f.run(['edit', editArgs.ref, '--edits-file', editsFile, '--dry-run']);
        assert.equal(answer.error.code, 'E_BASE_REV');
        fs.writeFileSync(editsFile, JSON.stringify(edits));
        assert.equal((await f.run(['edit', editArgs.ref, '--edits-file', editsFile, '--base-rev', 'r'])).error.code, 'E_JSON');
        fs.writeFileSync(editsFile, JSON.stringify({edits, baseRev: 'r'}));
        assert.equal((await f.run(['edit', editArgs.ref, '--edits-file', editsFile, '--base-rev', 'r'])).error.code, 'E_ARGS');
    } finally { await f.close(); }
});

test('CLI suite commands enforce content sources, saved revision and execution binding', async () => {
    const f = await fixture();
    try {
        const suiteFile = path.join(f.home, 'suite.json');
        fs.writeFileSync(suiteFile, suite);
        assert.equal((await f.run(['tests'])).code, 0);
        assert.deepEqual(f.calls.at(-1), {method: 'list_files', args: {kind: 'test'}});
        assert.equal((await f.run(['test-check', '--file', suiteFile])).code, 0);
        assert.deepEqual(f.calls.at(-1), {method: 'validate_test_suite', args: {content: suite}});
        assert.equal((await f.run(['test-check', '--stdin'], suite)).code, 0);
        assert.deepEqual(f.calls.at(-1), {method: 'validate_test_suite', args: {content: suite}});
        const ref = '/自动化/tests/Smoke.json';
        assert.equal((await f.run(['test', ref])).error.code, 'E_BASE_REV');
        assert.equal((await f.run(['test', ref, '--expected-rev', 'r'])).error.code, 'E_NOT_BOUND');
        f.bind();
        assert.equal((await f.run(['test', ref, '--expected-rev', 'r', '--case', 'initial-score'])).code, 0);
        assert.deepEqual(f.calls.at(-1), {method: 'run_test_suite', args: {ref, expectedRev: 'r', caseNames: ['initial-score']}, session: 'fixture-session'});
        assert.equal((await f.run(['test', ref, '--expected-rev', 'r'])).code, 0);
        assert.deepEqual(f.calls.at(-1).args, {ref, expectedRev: 'r'});
        for (const args of [['tests', 'extra'], ['test-check', '--file', suiteFile, '--stdin'],
            ['test', ref, '--expected-rev', 'r', '--case', 'one', '--case', 'two'],
            ['test', ref, '--expected-rev', 'r', '--json', '{}'],
            ['test', ref, '--expected-rev', 'r', '--case', 'x'.repeat(101)]]) {
            const before = f.calls.length;
            assert.equal((await f.run(args)).error.code, 'E_ARGS');
            assert.equal(f.calls.length, before);
        }
        assert.equal((await f.run(['test-check'])).error.code, 'E_INPUT');
    } finally { await f.close(); }
});

test('strict suite semantic failures preserve full stdout, explicit boolean pass and legacy exits', async () => {
    const f = await fixture();
    try {
        f.bind();
        const args = ['test', '/自动化/tests/Smoke.json', '--expected-rev', 'r'];
        for (const result of [
            {passed: false, summary: {failed: 1, errors: 0, skipped: 0}, cases: [{name: 'failure'}]},
            {passed: true, summary: {failed: 0, errors: 1, skipped: 0}},
            {passed: true, summary: {failed: 0, errors: 0, skipped: 1}},
            {passed: true, errors: [{code: 'E_DIAGNOSTICS_BUDGET'}]},
            {passed: true, errors: 1},
            {passed: true, skipped: 1},
            {passed: true, complete: false},
            {passed: true, partial: true},
            {passed: 1, summary: {failed: 0, errors: 0, skipped: 0}},
            {summary: {failed: 0, errors: 0, skipped: 0}}
        ]) {
            f.result(result);
            assert.equal((await f.run(args)).code, 0);
            const strict = await f.run([...args, '--strict-exit']);
            assert.equal(strict.code, 2, strict.stderr);
            assert.equal(strict.error.code, 'E_VERIFICATION_FAILED');
            assert.deepEqual(strict.result, result);
        }
        f.result({passed: true, summary: {passed: 1, failed: 0, errors: 0, skipped: 0}, cases: []});
        assert.equal((await f.run([...args, '--strict-exit'])).code, 0);
        f.result({passed: true, complete: true, skipped: 2, summary: {passed: 1, failed: 0, errors: 0, skipped: 2},
            scope: {fullSuite: false, caseNames: ['one'], excludedCases: 2}});
        assert.equal((await f.run([...args, '--case', 'one', '--strict-exit'])).code, 0);
        f.result({passed: true, skipped: 2, summary: {passed: 1, failed: 0, errors: 0, skipped: 2},
            scope: {fullSuite: false, caseNames: ['one'], excludedCases: 1}});
        assert.equal((await f.run([...args, '--strict-exit'])).code, 2, 'Unattributed skips must not pass');
        f.result({valid: false, diagnostics: [{message: 'Invalid assertion grammar'}]});
        // valid:false exits 2 by default, same as check (GANDI_CHECK_EXIT=0 is covered in diagnostics.test.mjs)
        const byDefault = await f.run(['test-check', '--stdin'], suite);
        assert.equal(byDefault.code, 2);
        assert.equal(byDefault.error.code, 'E_CHECK_INVALID');
        assert.equal(byDefault.result.valid, false);
        const invalid = await f.run(['test-check', '--stdin', '--strict-exit'], suite);
        assert.equal(invalid.code, 2);
        assert.equal(invalid.result.valid, false);
        f.result({valid: true, diagnostics: []});
        assert.equal((await f.run(['test-check', '--stdin', '--strict-exit'], suite)).code, 0);
        f.result({passed: 0, failed: 1, results: []});
        assert.equal((await f.run(['assert', '--json', '{"checks":["score == 0"]}', '--strict-exit'])).code, 2);
        f.result({passed: 1, failed: 0, results: []});
        assert.equal((await f.run(['assert', '--json', '{"checks":["score == 0"]}', '--strict-exit'])).code, 0);
    } finally { await f.close(); }
});

test('offline edit/test help and shared guides document exact validated assertion grammar', async () => {
    for (const command of ['edit', 'tests', 'test', 'test-check']) {
        const result = await invoke([command, '--help'], {GANDI_CLI_ENDPOINT: 'http://127.0.0.1:1'});
        assert.equal(result.code, 0, result.stderr);
        assert.match(result.stdout, new RegExp(`gandi ${command}`));
    }
    assert.match(guides.testing, /"checks":\["score == 0"\]/);
    assert.match(guides.testing, /fresh background realm/);
    assert.match(guides.testing, /same captured project snapshot/);
    assert.match(guides.testing, /never auto-install/);
    assert.match(guides.start, /preview/);
});
