/** Synchronous, request-local fingerprinting and independent root printing. */
import {hashSegment, type PageSource, type PrintedPage, type PrintedScript, type SegmentPrintOptions} from './segmentPrint';
import {printDslSegmentsWithRanges, type PrintSegmentRequest} from './printer';
import coreSchema from './core-schema.json';

/**
 * Hash every current root before preparing the printer, and print only changed
 * requests. Inputs must be stable plain VM records during this synchronous call;
 * no derived state survives it. commentIndex belongs to this refresh only.
 * Like fingerprintSegmentOf, positions affects text, never the returned hash;
 * omit previousHash to force a print after context/identifiers/frames change.
 * Duplicate requests remain independent and results retain request order.
 */
export const fingerprintSegmentsOf = (page: PageSource, printed: PrintedPage,
    requests: ReadonlyArray<{topId: string; previousHash?: string}>, options: SegmentPrintOptions = {}):
    Array<{topId: string; hash: string; script: PrintedScript | null}> => {
    const {commentIndex, ...printOptions} = options;
    const comments = page.comments ?? {};
    const results = requests.map(({topId}) => ({topId,
        hash: hashSegment(page.blocks, topId, comments, {commentIndex}), script: null as PrintedScript | null}));
    const changed: number[] = [];
    for (let index = 0; index < requests.length; index++) {
        if (results[index].hash !== requests[index].previousHash) changed.push(index);
    }
    // In particular, unchanged requests do not prepare schema/context/procedures.
    if (!changed.length) return results;

    const aliasesBefore = new Map<string, number | undefined>();
    for (const segment of printed.segments) {
        if (segment.kind === 'script' && segment.topId !== null && !aliasesBefore.has(segment.topId)) {
            aliasesBefore.set(segment.topId, segment.aliasesBefore);
        }
    }
    const printRequests: PrintSegmentRequest[] = changed.map(index => ({topId: results[index].topId,
        options: {...printOptions, identifiers: printed.identifiers,
            reservedNames: printed.aliases.slice(0, aliasesBefore.get(results[index].topId) ?? printed.aliases.length)}}));
    const batches = printDslSegmentsWithRanges(page.blocks, comments,
        page.schema ?? coreSchema as NonNullable<PageSource['schema']>, page.context ?? {}, printRequests);
    const framedRoots = new Set<string>();
    for (const frame of Object.values(page.frames ?? {})) for (const topId of frame.blocks ?? []) framedRoots.add(topId);
    for (let index = 0; index < changed.length; index++) {
        const result = results[changed[index]];
        const body = batches[index];
        const segment = body.segments.find(item => item.kind === 'script' && item.topId === result.topId);
        if (!segment) continue;
        const plain = body.text.slice(segment.start, segment.end);
        const framed = framedRoots.has(result.topId);
        const breaks: number[] = [];
        if (framed) for (let offset = plain.indexOf('\n'); offset >= 0; offset = plain.indexOf('\n', offset + 1)) breaks.push(offset);
        const shifted = (offset: number): number => {
            let low = 0, high = breaks.length;
            while (low < high) {
                const middle = (low + high) >>> 1;
                if (breaks[middle] < offset) low = middle + 1;
                else high = middle;
            }
            return offset + low * 4;
        };
        result.script = {hash: result.hash,
            text: framed ? plain.split('\n').map((line, lineIndex) => lineIndex ? `    ${line}` : line).join('\n') : plain,
            map: body.statements.filter(item => item.start >= segment.start && item.end <= segment.end)
                .map(item => ({id: item.id, start: shifted(item.start - segment.start), end: shifted(item.end - segment.start),
                    kind: 'statement' as const})),
            declarations: body.declarations, identifiers: body.identifiers,
            ...(segment.problems ? {problems: segment.problems} : {})};
    }
    return results;
};
