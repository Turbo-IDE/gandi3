import {checkSegment} from '../dsl/selfcheck';
import type {CheckBatch} from './checkWorker';

self.onmessage = (event: MessageEvent<CheckBatch>) => {
    const {source, checks, declarations} = event.data;
    try {
        const results = checks.map(({topId, text}) => checkSegment(source, topId, text, declarations));
        self.postMessage({results});
    } catch { self.postMessage({error: true}); }
};
