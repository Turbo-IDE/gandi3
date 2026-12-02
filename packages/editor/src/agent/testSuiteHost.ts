import {BackgroundStage} from '@/runner/host';
import {FileError, type VirtualFiles} from './virtualFiles';
import type {OperationContext} from './operation';
import {parseTestSuite, executeTestSuite} from './testSuite';
import type {RunnerProjectOptions} from '@/runner/protocol';
export interface SuiteProjectSource {
    version(): number;
    save(): Promise<ArrayBuffer>;
    options(): RunnerProjectOptions;
}
export const runSavedTestSuite = async (files: VirtualFiles, args: {ref: string; expectedRev: string; caseNames?: string[]},
    source: SuiteProjectSource, operation: OperationContext) => {
    operation.check();
    const version = source.version(); const options = {...source.options()};
    const file = await files.read(args.ref); operation.check();
    if (file.kind !== 'test' || file.encoding !== 'utf8') throw new FileError('E_TEST_SUITE', 'Expected a saved virtual test suite JSON', file.path);
    if (file.rev !== args.expectedRev) throw new FileError('E_CONFLICT', 'Test suite changed; reread its revision', file.path);
    const suite = parseTestSuite(file.content);
    const check = (): void => {
        operation.check(); files.assertCurrent();
        if (files.revisionNow(file.id) !== args.expectedRev)
            throw new FileError('E_CONFLICT', 'Saved test suite changed during baseline capture or execution', file.path);
        if (source.version() !== version || JSON.stringify(source.options()) !== JSON.stringify(options))
            throw new FileError('E_PROJECT_CHANGED', 'Project changed during test suite; results cannot be attributed to the captured baseline');
    };
    check();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    let snapshot: ArrayBuffer;
    try {
        snapshot = await Promise.race([source.save(), new Promise<never>((_, reject) => {
            onAbort = () => reject(new FileError('E_CANCELLED', 'Test baseline capture cancelled'));
            operation.signal.addEventListener('abort', onAbort, {once: true});
            timer = setTimeout(() => reject(new FileError('E_TEST_TIMEOUT', 'Test baseline capture exceeded 30 seconds')), 30000);
            if (operation.signal.aborted) onAbort();
        })]);
        check();
        if (!(snapshot instanceof ArrayBuffer) || snapshot.byteLength > 16 * 1024 * 1024)
            throw new FileError('E_SIZE', 'Test baseline exceeds 16 MiB or is not an SB3 buffer');
    } finally {
        if (timer !== undefined) clearTimeout(timer);
        if (onAbort) operation.signal.removeEventListener('abort', onAbort);
    }
    const report = await executeTestSuite(suite, {
        check, signal: operation.signal, caseNames: args.caseNames,
        projectStamp: `${operation.generation}:${version}`,
        createCaseRunner: () => {
            check();
            // Every case gets a fresh iframe/module realm and the SAME immutable saved baseline.
            // The normal interactive background runner is never stopped or commandeered.
            return new BackgroundStage({version: () => version, options: () => ({...options}),
                save: async () => snapshot.slice(0)});
        }
    });
    check();
    return {...report, passed: report.ok,
        summary: {passed: report.passed, failed: report.failed, errors: report.errors, skipped: report.skipped},
        scope: {caseNames: args.caseNames ?? suite.cases.map(item => item.name),
            fullSuite: !args.caseNames, excludedCases: args.caseNames ? report.skipped : 0}, suiteFile: {id: file.id, path: file.path, rev: file.rev},
        baseline: {generation: operation.generation, version, bytes: snapshot.byteLength, options},
        hostProjectModified: false,
        determinism: 'Fresh realm and same project snapshot per case. Frame time is simulated; random numbers, network, audio and third-party wall clocks are not frozen.'};
};
