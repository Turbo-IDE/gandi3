// Compile-time compatibility of the established public path and print-only module.
import type * as Public from '../segments';
import type * as Print from '../segmentPrint';
import type {Schema, SourceMapEntry} from '../compiler';
import type {PrintedSegment, PrintContext, PrintOptions} from '../printer';
import type {BlockTable, CommentTable, FrameTable} from '../blocks';
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
export type PrintSplitCompatibility = [
    Assert<Equal<Public.PageSource, Print.PageSource>>,
    Assert<Equal<Public.PageSegment, Print.PageSegment>>,
    Assert<Equal<Public.PrintedPage, Print.PrintedPage>>,
    Assert<Equal<Public.PrintedScript, Print.PrintedScript>>,
    Assert<Equal<Public.SegmentCommentIndex, Print.SegmentCommentIndex>>,
    Assert<Equal<Public.SegmentHashOptions, Print.SegmentHashOptions>>,
    Assert<Equal<Public.SegmentPrintOptions, Print.SegmentPrintOptions>>,
    Assert<Equal<Public.PageSource, {blocks: BlockTable; comments?: CommentTable; frames?: FrameTable; schema?: Schema; context?: PrintContext}>>,
    Assert<Public.PageSegment extends PrintedSegment & {hash: string} ? true : false>,
    Assert<PrintedSegment & {hash: string} extends Public.PageSegment ? true : false>,
    Assert<Equal<Public.PrintedPage['map'], SourceMapEntry[]>>,
    Assert<Equal<Public.PrintedScript['map'], SourceMapEntry[]>>,
    Assert<Equal<Public.SegmentPrintOptions, PrintOptions & {commentIndex?: Public.SegmentCommentIndex}>>,
    Assert<Equal<typeof Public.printPage, (page: Public.PageSource, options?: PrintOptions) => Public.PrintedPage>>,
    Assert<Equal<typeof Public.fingerprintSegmentOf, (page: Public.PageSource, printed: Public.PrintedPage, topId: string,
        previousHash?: string, options?: Public.SegmentPrintOptions) => {hash: string; script: Public.PrintedScript | null}>>
];
