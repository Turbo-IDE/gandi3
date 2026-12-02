import {validateToolArgs} from '../../../cli/lib/tool-contract.mjs';
import type {RunOptions, StateQuery, LogQuery} from './runner';
import {assertionSyntaxError} from './assertionSyntax';

/** The factory must capture ONE frozen project baseline; each invocation owns a new, private stage. */
export interface TestCaseRunner {
    run(options: RunOptions, operation: TestSuiteOperation): Promise<Record<string, unknown>>;
    assert(checks: string[]): Promise<Record<string, unknown>>;
    readLogs(query: LogQuery, operation?: TestSuiteOperation): Promise<Record<string, unknown>>;
    readState(query: StateQuery): Promise<Record<string, unknown>>;
    dispose(reason?: string): void;
}
export interface TestSuiteOperation {check(): void; signal: AbortSignal}
export interface TestSuiteDependencies extends TestSuiteOperation {
    createCaseRunner(): TestCaseRunner;
    caseNames?: string[];
    projectStamp?: string;
}
export interface TestSuiteCase {name: string; run: RunOptions & {frames: number}; checks: string[]}
export interface TestSuite {version: 1; name: string; cases: TestSuiteCase[]; evidence?: {logs?: boolean; state?: boolean}}
export const TEST_SUITE_LIMITS = Object.freeze({bytes: 256 * 1024, cases: 20, frames: 3600, totalFrames: 7200,
    checks: 50, checkLength: 256, nameLength: 100, inputs: 1000, setup: 50, samples: 100,
    wallMs: 90000, evidenceBytes: 64 * 1024, caseBytes: 128 * 1024, resultBytes: 1024 * 1024});
const fail = (code: string, message: string): Error & {code: string} => Object.assign(new Error(message), {code});
const invalid = (message: string): never => {throw fail('E_TEST_SUITE', message);};
const isObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value: unknown, allowed: string[], at: string): Record<string, unknown> => {
    if (!isObject(value)) return invalid(`${at} must be an object`);
    for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid(`Unknown property ${at}.${key}`);
    return value;
};
const text = (value: unknown, max: number, at: string): void => {
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
        invalid(`${at} must be nonempty text of at most ${max} characters without control characters`);
};

/** Reject non-JSON objects/accessors/cycles before either shared validation or serialization. */
const jsonInput = (value: unknown): string => {
    let nodes = 0, bytes = 0;
    const seen = new Set<object>();
    const visit = (item: unknown, depth: number): void => {
        if (++nodes > 50000 || depth > 32) invalid('Suite JSON is too complex');
        if (typeof item === 'string') {
            if (item.length > TEST_SUITE_LIMITS.bytes) invalid('Suite exceeds 256 KiB');
            bytes += new TextEncoder().encode(item).length + 2;
        }
        else if (item === null || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) bytes += 24;
        else if (typeof item === 'object' && item !== null) {
            if (seen.has(item)) invalid('Suite JSON contains a cycle');
            if (Array.isArray(item) && item.length > 50000) invalid('Suite JSON array is too large');
            const prototype = Object.getPrototypeOf(item);
            if (!Array.isArray(item) && prototype !== Object.prototype && prototype !== null) invalid('Suite must contain plain JSON objects');
            if (Array.isArray(item) && prototype !== Array.prototype) invalid('Suite must contain plain JSON arrays');
            if (Object.getOwnPropertyDescriptor(item, 'toJSON')) invalid('Suite cannot contain serialization hooks');
            seen.add(item);
            for (const key in item) {
                if (!Object.prototype.hasOwnProperty.call(item, key)) invalid('Suite has inherited properties');
                if (Array.isArray(item) && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length))
                    invalid('Suite arrays cannot contain named properties');
                const descriptor = Object.getOwnPropertyDescriptor(item, key);
                if (!descriptor || !('value' in descriptor)) return invalid('Suite cannot contain accessors');
                bytes += new TextEncoder().encode(key).length + 4;
                visit(descriptor.value, depth + 1);
                if (bytes > TEST_SUITE_LIMITS.bytes) invalid('Suite exceeds 256 KiB');
            }
            seen.delete(item);
        } else invalid('Suite must contain only finite JSON values');
        if (bytes > TEST_SUITE_LIMITS.bytes) invalid('Suite exceeds 256 KiB');
    };
    visit(value, 0);
    const content = JSON.stringify(value);
    if (new TextEncoder().encode(content).length > TEST_SUITE_LIMITS.bytes) invalid('Suite exceeds 256 KiB');
    return content;
};

/** Server-authoritative schema; transport contracts may call this after generic object validation. */
export const validateTestSuite = (suite: unknown): TestSuite => {
    // Snapshot input as well: mutations by a caller while an execution awaits cannot change later cases.
    const copy: unknown = JSON.parse(jsonInput(suite));
    const root = keys(copy, ['version', 'name', 'cases', 'evidence'], 'suite');
    if (root.version !== 1) invalid('suite.version must be 1');
    text(root.name, TEST_SUITE_LIMITS.nameLength, 'suite.name');
    if (!Array.isArray(root.cases) || root.cases.length < 1 || root.cases.length > TEST_SUITE_LIMITS.cases)
        return invalid('suite.cases must contain 1..20 cases');
    if (root.evidence !== undefined) {
        const evidence = keys(root.evidence, ['logs', 'state'], 'suite.evidence');
        for (const value of Object.values(evidence)) if (typeof value !== 'boolean') invalid('evidence flags must be boolean');
    }
    const names = new Set<string>();
    let totalFrames = 0;
    for (const [index, item] of root.cases.entries()) {
        const at = `suite.cases[${index}]`;
        const entry = keys(item, ['name', 'run', 'checks'], at);
        text(entry.name, TEST_SUITE_LIMITS.nameLength, `${at}.name`);
        if (names.has(entry.name as string)) invalid(`Duplicate case name: ${entry.name}`);
        names.add(entry.name as string);
        const run = keys(entry.run, ['frames', 'greenFlag', 'setup', 'inputs', 'read', 'sampleEvery', 'until', 'scene', 'background', 'scenes'], `${at}.run`);
        if (!Object.prototype.hasOwnProperty.call(run, 'frames')) invalid(`${at}.run.frames is required`);
        validateToolArgs('run', run);
        validateToolArgs('assert', {checks: entry.checks});
        const checks = entry.checks as string[];
        if (checks.length > TEST_SUITE_LIMITS.checks) invalid(`${at}.checks exceeds 50 checks`);
        const syntax = (expression: string, location: string): void => {
            text(expression, TEST_SUITE_LIMITS.checkLength, location);
            const problem = assertionSyntaxError(expression);
            if (problem) invalid(`${location}: ${problem}`);
        };
        checks.forEach(check => syntax(check, `${at}.checks`));
        const frames = run.frames as number;
        totalFrames += frames;
        if (totalFrames > TEST_SUITE_LIMITS.totalFrames) invalid('Combined case frames exceed 7200');
        if (run.greenFlag === undefined) run.greenFlag = true;
        if (run.sampleEvery === undefined) run.sampleEvery = 0;
        if ((run.sampleEvery as number) > TEST_SUITE_LIMITS.frames ||
            ((run.sampleEvery as number) > 0 && Math.ceil(frames / (run.sampleEvery as number)) > TEST_SUITE_LIMITS.samples))
            invalid(`${at}.run would exceed 100 trajectory samples`);
        if (Array.isArray(run.until)) run.until.forEach(check => syntax(check, `${at}.run.until`));
        if (Array.isArray(run.inputs) && run.inputs.length > TEST_SUITE_LIMITS.inputs) invalid(`${at}.run.inputs exceeds 1000`);
        for (const event of (run.inputs ?? []) as Record<string, unknown>[]) {
            if ((event.frame as number) >= frames) invalid(`${at}.run input frame lies outside execution`);
            if (event.key !== undefined) text(event.key, 100, `${at}.run.inputs.key`);
        }
        if (run.scene !== undefined) text(run.scene, 200, `${at}.run.scene`);
        if (Array.isArray(run.background)) {
            if (run.background.length > 20) invalid(`${at}.run.background exceeds 20 scenes`);
            run.background.forEach(name => text(name, 200, `${at}.run.background`));
        }
        for (const step of (run.setup ?? []) as Record<string, unknown>[]) {
            if (step.scene !== undefined) text(step.scene, 200, `${at}.run.setup.scene`);
            if (step.frame !== undefined && (step.frame as number) >= frames) invalid(`${at}.run setup frame lies outside execution`);
            for (const field of ['variables', 'lists', 'sprites']) {
                const values = step[field];
                if (!isObject(values)) continue;
                if (Object.keys(values).length > 100) invalid(`${at}.run.setup.${field} exceeds 100 entries`);
                for (const [name, value] of Object.entries(values)) {
                    text(name, 100, `${at}.run.setup.${field} name`);
                    if (Array.isArray(value) && value.length > 1000) invalid(`${at}.run.setup list exceeds 1000 items`);
                }
            }
            if (Array.isArray(step.broadcast) && step.broadcast.length > 100) invalid('setup broadcast exceeds 100 items');
        }
        if (isObject(run.read)) {
            if (run.read.scene !== undefined) text(run.read.scene, 200, `${at}.run.read.scene`);
            for (const [key, values] of Object.entries(run.read)) {
                if (!Array.isArray(values)) continue; // scene (text) and scenes / locals (flags) are not name lists
                if (key === 'scene') continue;
                if (values.length > 100) invalid(`${at}.run.read selection exceeds 100 names`);
                values.forEach(name => text(name, 100, `${at}.run.read name`));
            }
        }
    }
    return root as unknown as TestSuite;
};
export const parseTestSuite = (content: string): TestSuite => {
    if (typeof content !== 'string' || content.length > TEST_SUITE_LIMITS.bytes ||
        new TextEncoder().encode(content).length > TEST_SUITE_LIMITS.bytes) invalid('Suite content exceeds 256 KiB UTF-8');
    let suite: unknown;
    try {suite = JSON.parse(content);} catch {invalid('Suite content must be strict JSON');}
    return validateTestSuite(suite);
};

interface BoundedValue {data: unknown; truncated: boolean}
/** Never stringify an unbounded VM value; visit bounded prefixes with conservative escaped-JSON costs. */
const bounded = (value: unknown, maxBytes: number): BoundedValue => {
    let left = maxBytes - 64, truncated = false, nodes = 0;
    const seen = new Set<object>();
    const cut = (): null => {truncated = true; return null;};
    const clone = (item: unknown, depth: number): unknown => {
        if (left < 16 || ++nodes > 8000 || depth > 10) return cut();
        left -= 16;
        if (item === null || typeof item === 'boolean') return item;
        if (typeof item === 'number') {
            if (!Number.isFinite(item) || left < 24) return cut();
            left -= 24;
            return item;
        }
        if (typeof item === 'string') {
            const count = Math.max(0, Math.min(item.length, 4096, Math.floor(left / 6)));
            left -= count * 6;
            if (count < item.length) truncated = true;
            return item.slice(0, count);
        }
        if (!isObject(item) && !Array.isArray(item)) return cut();
        if (seen.has(item)) return cut();
        seen.add(item);
        let result: unknown;
        if (Array.isArray(item)) {
            const out: unknown[] = [];
            for (let i = 0; i < item.length; i++) {
                if (i >= 100 || left < 32) {truncated = true; break;}
                const descriptor = Object.getOwnPropertyDescriptor(item, String(i));
                out.push(descriptor && 'value' in descriptor ? clone(descriptor.value, depth + 1) : cut());
            }
            result = out;
        } else {
            const out: Record<string, unknown> = Object.create(null);
            let count = 0;
            for (const key in item) {
                if (!Object.prototype.hasOwnProperty.call(item, key)) continue;
                if (++count > 100 || key.length > 256 || left < 32 + key.length * 6) {truncated = true; break;}
                left -= 8 + key.length * 6;
                const descriptor = Object.getOwnPropertyDescriptor(item, key);
                out[key] = descriptor && 'value' in descriptor ? clone(descriptor.value, depth + 1) : cut();
            }
            result = out;
        }
        seen.delete(item);
        return result;
    };
    return {data: clone(value, 0), truncated};
};
export interface TestCaseReport {
    name: string; status: 'passed' | 'failed' | 'error' | 'skipped'; complete: boolean;
    requestedFrames: number; greenFlag: boolean; setupControlled: boolean; frames?: number; framesStepped?: number;
    stopReason?: string; startedScene?: BoundedValue; checks?: {passed: number; failed: number}; assertions?: BoundedValue;
    error?: {code: string; message: string}; failureReasons?: string[];
    evidence?: {state?: BoundedValue; logs?: BoundedValue; trajectory?: BoundedValue};
}
export interface TestSuiteReport {
    version: 1; name: string; valid: true; complete: boolean; ok: boolean; projectStamp?: string;
    passed: number; failed: number; errors: number; skipped: number; cases: TestCaseReport[]; warnings: string[];
}
const codeOf = (error: unknown): string => isObject(error) && typeof error.code === 'string' ? error.code : 'E_TEST_CASE';
const fatal = (error: unknown): boolean => /CANCEL|PROJECT_CHANGED|PERM|DENIED|APPROVAL|AUTH|TEST_TIMEOUT/.test(codeOf(error)) ||
    (error instanceof Error && error.name === 'AbortError');
const loaded = (value: Record<string, unknown>, at: string): void => {
    if (value.status !== 'loaded' || value.stale === true || value.loaded === false || value.evaluated === false || value.complete === false ||
        (value.runner !== undefined && value.runner !== 'background'))
        throw fail('E_TEST_RESULT', `${at} was not evaluated against a loaded, current case runner`);
};
const assertionCounts = (value: Record<string, unknown>, checks: string[]): {passed: number; failed: number} => {
    loaded(value, 'Assertions');
    if (!Array.isArray(value.results) || value.results.length !== checks.length)
        throw fail('E_TEST_RESULT', 'Assertion result count does not match the requested checks');
    let passed = 0;
    for (const [index, result] of value.results.entries()) {
        if (!isObject(result) || result.expression !== checks[index] || typeof result.pass !== 'boolean' ||
            (result.pass && result.error !== undefined)) throw fail('E_TEST_RESULT', 'Malformed assertion result');
        if (result.pass) passed++;
    }
    const failed = checks.length - passed;
    if (value.passed !== passed || value.failed !== failed) throw fail('E_TEST_RESULT', 'Assertion counters do not match results');
    return {passed, failed};
};

/** Independent private stages only. Disposal must terminate the worker and all queued/late operations. */
export const executeTestSuite = async (input: TestSuite | unknown, dependencies: TestSuiteDependencies): Promise<TestSuiteReport> => {
    const suite = validateTestSuite(input);
    const selection = dependencies.caseNames;
    if (selection !== undefined && (!Array.isArray(selection) || !selection.length || new Set(selection).size !== selection.length ||
        selection.some(name => !suite.cases.some(entry => entry.name === name)))) invalid('caseNames must select unique existing cases');
    const selected = selection?.slice();
    const projectStamp = dependencies.projectStamp;
    if (projectStamp !== undefined) text(projectStamp, 256, 'projectStamp');
    const controller = new AbortController();
    let active: TestCaseRunner | undefined, stopped: unknown;
    const dispose = (reason: string): void => {
        const runner = active;
        active = undefined;
        if (runner) {try {runner.dispose(reason);} catch { /* disposal must not mask cancellation */ }}
    };
    const check = (): void => {
        try {dependencies.check();} catch (error) {stopped = error; controller.abort(error); throw error;}
        if (controller.signal.aborted) throw stopped ?? fail('E_CANCELLED', 'Test suite cancelled');
    };
    const operation: TestSuiteOperation = {check, signal: controller.signal};
    const cancel = (): void => {
        stopped = fail('E_CANCELLED', 'Test suite cancelled');
        controller.abort(stopped);
    };
    const onAbort = (): void => dispose('Test suite cancelled or timed out');
    controller.signal.addEventListener('abort', onAbort, {once: true});
    dependencies.signal.addEventListener('abort', cancel, {once: true});
    if (dependencies.signal.aborted) cancel();
    const timer = setTimeout(() => {
        stopped = fail('E_TEST_TIMEOUT', 'Test suite exceeded the 90 second wall-clock budget');
        controller.abort(stopped);
    }, TEST_SUITE_LIMITS.wallMs);
    const wait = async <T>(start: () => Promise<T>): Promise<T> => {
        check();
        let abort: (() => void) | undefined;
        try {
            const pending = Promise.resolve().then(() => {check(); return start();});
            const result = await Promise.race([pending, new Promise<never>((_resolve, reject) => {
                abort = () => reject(stopped ?? fail('E_CANCELLED', 'Test suite cancelled'));
                controller.signal.addEventListener('abort', abort, {once: true});
                if (controller.signal.aborted) abort();
            })]);
            check();
            return result;
        } finally {if (abort) controller.signal.removeEventListener('abort', abort);}
    };
    const reports: TestCaseReport[] = [];
    const ownedRunners = new WeakSet<object>();
    const selectedCount = suite.cases.filter(entry => !selected || selected.includes(entry.name)).length;
    // Reserve summary/metadata space and divide the total budget, never trim away case outcomes.
    const payloadBudget = Math.min(TEST_SUITE_LIMITS.caseBytes - 8192,
        Math.floor((TEST_SUITE_LIMITS.resultBytes - 65536) / selectedCount));
    try {
        check();
        for (const entry of suite.cases) {
            check();
            const report: TestCaseReport = {name: entry.name, status: 'skipped', complete: false,
                requestedFrames: entry.run.frames, greenFlag: entry.run.greenFlag !== false,
                setupControlled: !!entry.run.setup?.length};
            reports.push(report);
            if (selected && !selected.includes(entry.name)) continue;
            let run: Record<string, unknown> | undefined;
            try {
                check();
                active = dependencies.createCaseRunner();
                check();
                if (ownedRunners.has(active)) throw fail('E_TEST_ISOLATION', 'Factory reused a stage from an earlier case');
                ownedRunners.add(active);
                const runner = active;
                run = await wait(() => runner.run(entry.run, operation));
                check();
                if (!isObject(run) || !Number.isSafeInteger(run.frames) || (run.frames as number) < 1 ||
                    (run.frames as number) > entry.run.frames || run.complete === false || run.stale === true ||
                    (run.status !== undefined && run.status !== 'loaded') ||
                    (run.runner !== undefined && run.runner !== 'background')) throw fail('E_TEST_RESULT', 'Malformed or incomplete run result');
                report.frames = run.frames as number;
                if (Number.isSafeInteger(run.framesStepped)) report.framesStepped = run.framesStepped as number;
                report.stopReason = typeof run.stopReason === 'string' ? run.stopReason.slice(0, 100) : 'frame_limit';
                if (isObject(run.startedScene)) report.startedScene = bounded(run.startedScene, 1024);
                const assertions = await wait(() => runner.assert(entry.checks));
                check();
                report.checks = assertionCounts(assertions, entry.checks);
                report.assertions = bounded(assertions, Math.floor(payloadBudget / 4));
                report.status = report.checks.failed ? 'failed' : 'passed';
                report.complete = true;
                report.failureReasons = [];
                if (report.checks.failed) report.failureReasons.push('checks_failed');
                if (entry.run.until?.length && (run.untilSatisfied === false || run.conditionMet !== true || run.stopReason !== 'condition' ||
                    !Array.isArray(run.untilResults) || run.untilResults.length !== entry.run.until.length ||
                    !run.untilResults.every((result, index) => isObject(result) && result.expression === entry.run.until?.[index] &&
                        result.pass === true && result.error === undefined))) {
                    report.status = 'failed'; report.failureReasons.push('until_not_satisfied');
                }
                if (!entry.run.until?.length && run.frames !== entry.run.frames) {
                    report.status = 'failed'; report.failureReasons.push('incomplete_frames');
                }
                if (run.skinsReady === false || (isObject(run.load) && run.load.skinsReady === false)) {
                    report.status = 'failed'; report.failureReasons.push('skins_not_ready');
                }
            } catch (error) {
                check();
                if (fatal(error)) throw error;
                report.status = 'error'; report.complete = false;
                report.error = {code: codeOf(error).slice(0, 100), message: error instanceof Error ? error.message.slice(0, 1000) : 'Case execution failed'};
            }
            try {
                if (active) {
                    // Logs are mandatory for verdicts even when successful-case log evidence is disabled.
                    const runner = active;
                    const logs = await wait(() => runner.readLogs({limit: 50}, operation));
                    check();
                    loaded(logs, 'Diagnostics');
                    if (!Array.isArray(logs.runtimeErrors) || (isObject(logs.errorCoverage) && logs.errorCoverage.installed === false))
                        throw fail('E_TEST_RESULT', 'Diagnostics omitted runtimeErrors or were not installed');
                    if (logs.runtimeErrors.length || (Array.isArray(run?.runtimeErrors) && run.runtimeErrors.length)) {
                        if (report.status !== 'error') report.status = 'failed';
                        (report.failureReasons ??= []).push('runtime_errors');
                    }
                    if ((logs.pageErrors !== undefined && !Array.isArray(logs.pageErrors)) ||
                        (run?.pageErrors !== undefined && !Array.isArray(run.pageErrors)))
                        throw fail('E_TEST_RESULT', 'Malformed page error diagnostics');
                    if ((Array.isArray(logs.pageErrors) && logs.pageErrors.length) ||
                        (Array.isArray(run?.pageErrors) && run.pageErrors.length)) {
                        if (report.status !== 'error') report.status = 'failed';
                        (report.failureReasons ??= []).push('page_errors');
                    }
                    const evidence = report.evidence = {} as NonNullable<TestCaseReport['evidence']>;
                    const sectionBudget = Math.min(TEST_SUITE_LIMITS.evidenceBytes, Math.floor(payloadBudget / 4));
                    if (suite.evidence?.logs !== false || report.status !== 'passed') evidence.logs = bounded(logs, sectionBudget);
                    if (suite.evidence?.state !== false || report.status !== 'passed') {
                        const state = await wait(() => runner.readState(entry.run.read ?? {}));
                        check();
                        loaded(state, 'State evidence');
                        evidence.state = bounded(state, sectionBudget);
                    }
                    if (run?.samples !== undefined) evidence.trajectory = bounded(run.samples, sectionBudget);
                }
            } catch (error) {
                check();
                if (fatal(error)) throw error;
                report.status = 'error'; report.complete = false;
                report.error ??= {code: codeOf(error).slice(0, 100), message: error instanceof Error ? error.message.slice(0, 1000) : 'Evidence collection failed'};
            } finally {dispose('Test case finished');}
        }
        check();
        const count = (status: TestCaseReport['status']): number => reports.filter(report => report.status === status).length;
        return {version: 1, name: suite.name, valid: true, complete: true, ok: count('failed') === 0 && count('error') === 0,
            ...(projectStamp ? {projectStamp} : {}),
            passed: count('passed'), failed: count('failed'), errors: count('error'), skipped: count('skipped'), cases: reports,
            warnings: ['Cases use isolated stages from one frozen project baseline; setup controls runtime state only.',
                'Frame stepping is not RNG, network, audio playback, or third-party wall-clock determinism.',
                'Evidence is bounded; truncation is explicit. Diagnostic coverage excludes console-only and handled extension errors.']};
    } finally {
        clearTimeout(timer);
        dependencies.signal.removeEventListener('abort', cancel);
        controller.signal.removeEventListener('abort', onAbort);
        dispose('Test suite finished');
    }
};
