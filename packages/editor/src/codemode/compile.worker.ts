import {compileSegment, type SegmentCompileOptions} from '../dsl/segments';
self.onmessage = (event: MessageEvent<{text: string; options: SegmentCompileOptions}>) => {
    try { self.postMessage({result: compileSegment(event.data.text, event.data.options)}); }
    catch { self.postMessage({error: true}); }
};
