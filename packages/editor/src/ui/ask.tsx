import {createRoot, type Root} from 'react-dom/client';
import ConfirmDialog from './ConfirmDialog';
import {t} from '@/i18n';
import {approvalWaiting} from '@/agent/approvalStatus';

/** A single renderer, but a FIFO of independently cancellable requests. */
let host: HTMLDivElement | null = null;
let root: Root | null = null;
interface Pending {
    /** React key: each request gets a fresh dialog instance (see render). */
    id: number;
    options: AskOptions;
    informational: boolean;
    promise: Promise<boolean>;
    finish(answer: boolean): void;
}
const queue: Pending[] = [];
let nextId = 1;
const render = (): void => {
    if (!host) {
        host = document.createElement('div');
        host.className = 'ask-host';
        document.body.appendChild(host);
        root = createRoot(host);
    }
    const current = queue[0];
    if (!current) { root?.render(null); return; }
    const {options} = current;
    // The key matters: ConfirmDialog latches "already answered" in a ref, and without a key
    // React reuses the instance for the next request in the queue, whose buttons then do nothing.
    root?.render(<ConfirmDialog
        key={current.id}
        title={options.title}
        body={options.body}
        okLabel={options.okLabel ?? (current.informational ? t('知道了') : t('确定'))}
        danger={options.danger}
        onOk={() => current.finish(true)}
        onCancel={() => current.finish(false)}
    />);
};

export interface AskOptions {
    title: string;
    body?: React.ReactNode;
    okLabel?: string;
    danger?: boolean;
    /** Cancellation settles false and removes this exact request, even while queued. */
    signal?: AbortSignal;
}

const enqueue = (options: AskOptions, informational: boolean): Promise<boolean> => {
    // A script that calls alert() inside a loop sends the same notice every frame. One
    // notice already on screen or waiting says it; queueing each copy would take one click per frame.
    if (informational && !options.body && !options.signal) {
        const same = queue.find(p => p.informational && !p.options.body && p.options.title === options.title);
        if (same) return same.promise;
    }
    if (options.signal?.aborted) return Promise.resolve(false);
    let resolve!: (answer: boolean) => void;
    const promise = new Promise<boolean>(r => { resolve = r; });
    let settled = false;
    const finishApproval = informational ? () => {} : approvalWaiting(options.signal);
    const abort = (): void => pending.finish(false);
    const pending: Pending = {id: nextId++, options, informational, promise, finish: answer => {
        if (settled) return;
        settled = true;
        options.signal?.removeEventListener('abort', abort);
        finishApproval();
        const index = queue.indexOf(pending);
        if (index >= 0) queue.splice(index, 1);
        resolve(answer);
        if (index === 0) render();
    }};
    options.signal?.addEventListener('abort', abort, {once: true});
    queue.push(pending);
    if (queue.length === 1) render();
    return promise;
};

export const ask = (options: AskOptions): Promise<boolean> => enqueue(options, false);
export const tell = async (title: string, body?: React.ReactNode): Promise<void> => {
    await enqueue({title, body}, true);
};
export const cancelPendingQuestions = (): void => {
    for (const pending of [...queue]) pending.finish(false);
};
