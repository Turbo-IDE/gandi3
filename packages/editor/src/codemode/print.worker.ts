import {printPage} from '../dsl/segmentPrint';
import type {PrintTransport} from './printTransport';
self.onmessage = (event: MessageEvent<PrintTransport & {id: number}>) => {
    const {id, source, options} = event.data;
    try {self.postMessage({id, page: printPage(source, options)});}
    catch {self.postMessage({id, error: true});}
};
