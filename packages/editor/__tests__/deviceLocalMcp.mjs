import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {build} from 'esbuild';
import path from 'node:path';

// Bundle actual localMcp, deviceConnection and deviceTrust; only application/VM dependencies are fixtures.
// No network requests, real WebSockets, extension loading, or production device hub access.
const root = path.resolve(import.meta.dirname, '..');
let serial = 0;
const settle = async () => {for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));};
const fixture = async () => {
    const key = `__deviceLocalMcpTest${++serial}`;
    const state = {events: [], fetches: [], sockets: [], operations: [], toolCalls: [], opens: [], timers: new Map(), timerId: 0};
    globalThis[key] = state;
    const access = `globalThis.${key}`;
    const stubs = {
        react: 'export const useSyncExternalStore=()=>{};',
        '@/i18n': 'export const t=value=>value;export const tm=value=>value;',
        '@/ui/toast': 'export const toast={success(){},error(){},warn(){}};',
        './tools': `export const callTool=(method,args,context)=>{const s=${access};return new Promise((resolve,reject)=>{
            s.toolCalls.push({method,args,context,resolve,reject});s.events.push('tool-call');});};`,
        './approvalStatus': `export const observeApproval=()=>()=>{${access}.events.push('approval-cleanup');};`,
        './operation': `export const onProjectOperationChange=listener=>{${access}.projectChanged=listener;};
            export const projectOperationState=()=>({generation:'fixture-generation',loading:false});
            export const createResponseOperation=()=>{const controller=new AbortController();const context={generation:'fixture-generation',
                signal:controller.signal,check(){if(controller.signal.aborted)throw Object.assign(Error('cancelled'),{code:'E_CANCELLED'});},
                cancel(){${access}.events.push('operation-cancel');controller.abort();},
                dispose(){${access}.events.push('operation-dispose');controller.abort();},
                acknowledgeResponse(){${access}.events.push('response-acknowledge');}};
                ${access}.operations.push(context);return context;};`
    };
    const bundled = await build({stdin: {contents: "export * from './src/agent/localMcp';export {hasDeviceAuthorization} from './src/agent/deviceTrust';",
        resolveDir: root, loader: 'ts'}, bundle: true, write: false, format: 'esm', platform: 'node',
        plugins: [{name: key, setup(builder) {
            builder.onResolve({filter: /.*/}, args => Object.hasOwn(stubs, args.path) ? {path: args.path, namespace: key} : undefined);
            builder.onLoad({filter: /.*/, namespace: key}, args => ({contents: stubs[args.path], loader: 'js'}));
        }}]});
    const saved = new Map();
    const replace = (name, value) => {
        saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
    };
    const setTimer = (callback, ms) => {const id = ++state.timerId;state.timers.set(id, {callback, ms});return id;};
    const clearTimer = id => state.timers.delete(id);
    const browserFetch = (url, options) => new Promise((resolve, reject) => {
        state.events.push('fetch');state.fetches.push({url, options, resolve, reject});
    });
    class FakeWebSocket {
        static OPEN = 1;
        constructor(endpoint) {this.endpoint = endpoint;this.readyState = 0;this.sent = [];this.closes = 0;state.sockets.push(this);state.events.push('socket-create');}
        send(frame) {assert.equal(this.readyState, 1);this.sent.push(JSON.parse(frame));}
        open() {this.readyState = 1;this.onopen?.();}
        receive(message) {this.onmessage?.({data: JSON.stringify(message)});}
        close() {this.closes++;this.readyState = 3;state.events.push('socket-close');this.onclose?.({code: 1000});}
        remoteClose(code = 1006) {this.readyState = 3;this.onclose?.({code});}
    }
    replace('setTimeout', setTimer);replace('clearTimeout', clearTimer);
    replace('WebSocket', FakeWebSocket);replace('crypto', webcrypto);
    replace('window', {setTimeout: setTimer, clearTimeout: clearTimer, fetch: browserFetch,
        sessionStorage: {setItem() {}}, open(...args) {state.opens.push(args);state.events.push('authorization-open');}});
    replace('document', {title: 'Device transport test'});
    replace('localStorage', {getItem() {return null;}, setItem() {}, removeItem() {}});
    const api = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].contents).toString('base64'));
    const credential = (request, port = 54321) => ({editorId: JSON.parse(request.options.body).editorId,
        wsEndpoint: `ws://127.0.0.1:${port}/`, pairingToken: 'a'.repeat(48),
        grant: {persistent: true, capabilities: ['project', 'extensions', 'network']}});
    const resolveConnection = (request, port) => request.resolve(new Response(JSON.stringify({ok: true, result: credential(request, port)}),
        {headers: {'Content-Type': 'application/json'}}));
    const pair = socket => {socket.open();socket.receive({type: 'paired', generation: 'fixture-generation', session: 'fixture-session'});};
    const requestTool = (socket, id = 1) => socket.receive({type: 'request', id, method: 'run', args: {},
        generation: 'fixture-generation', session: 'fixture-session'});
    const fire = id => {const timer = state.timers.get(id);assert(timer, `Timer ${id} is no longer active`);state.timers.delete(id);timer.callback();};
    const cleanup = async () => {
        api.disconnectLocalMcp();
        for (const call of state.toolCalls) call.resolve({completedAfterDisconnect: true});
        for (const request of state.fetches) request.reject(Error('fixture cleanup'));
        await settle();
        assert.equal(state.timers.size, 0, 'No real or manual retry/request timers may leak');
        assert(state.sockets.every(socket => socket.readyState === 3), 'All created socket fixtures are retired');
        for (const [name, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else delete globalThis[name];
        }
        delete globalThis[key];
    };
    return {api, state, resolveConnection, pair, requestTool, fire, cleanup};
};

test('actual module supersedes concurrent initial discovery and ignores its late credential', async () => {
    const f = await fixture();
    try {
        f.api.resumeLocalMcp();assert.equal(f.state.fetches.length, 1);
        const old = f.state.fetches[0];
        f.api.authorizeLocalDevice();assert.equal(f.state.fetches.length, 2);
        assert(old.options.signal.aborted, 'Old actual device client request is aborted');
        f.resolveConnection(f.state.fetches[1]);await settle();
        assert.equal(f.state.sockets.length, 1);
        f.resolveConnection(old, 54322);await settle();
        assert.equal(f.state.sockets.length, 1, 'Late old discovery cannot create an orphan socket');
        f.pair(f.state.sockets[0]);assert.equal(f.api.getLocalMcpState().phase, 'paired');
        assert.equal(f.state.timers.size, 0);
    } finally {await f.cleanup();}
});

test('reauthorization closes paired old socket and cancels active trusted request BEFORE discovery fetch', async () => {
    const f = await fixture();
    try {
        f.api.resumeLocalMcp();f.resolveConnection(f.state.fetches[0]);await settle();
        const old = f.state.sockets[0];f.pair(old);f.requestTool(old);await settle();
        const call = f.state.toolCalls[0];assert(call);assert.equal(f.api.hasDeviceAuthorization(call.context), true);
        const start = f.state.events.length;
        f.api.authorizeLocalDevice();
        assert.equal(old.readyState, 3);assert.equal(old.closes, 1);assert(call.context.signal.aborted);
        const events = f.state.events.slice(start);
        assert(events.indexOf('operation-cancel') < events.indexOf('fetch'));
        assert(events.indexOf('socket-close') < events.indexOf('fetch'));
        f.resolveConnection(f.state.fetches[1], 54322);await settle();
        const next = f.state.sockets[1];f.pair(next);
        f.requestTool(next, 1);await settle();
        const replacement = f.state.toolCalls[1];assert(replacement);
        assert.equal(f.api.hasDeviceAuthorization(replacement.context), true);
        const oldFrames = old.sent.length, nextFrames = next.sent.length;
        call.resolve({late: true});await settle();
        assert.equal(old.sent.length, oldFrames);assert.equal(next.sent.length, nextFrames);
        assert(!f.state.events.includes('response-acknowledge'), 'Cancelled old work must not acknowledge completion');
        old.receive({type: 'request', id: 2, method: 'run', args: {}, generation: 'fixture-generation', session: 'fixture-session'});
        await settle();assert.equal(f.state.toolCalls.length, 2, 'Retired socket must not dispatch late requests');
        next.receive({type: 'cancel', id: 1});assert(replacement.context.signal.aborted,
            'Late old finally must not remove replacement request with the same ID');
        replacement.resolve({lateAfterCancel: true});await settle();
        assert.equal(next.sent.filter(frame => frame.type === 'response' && frame.result !== undefined).length, 0,
            'Cancellation may return an error response, never a successful late result');
        assert(!f.state.events.includes('response-acknowledge'));
        assert.equal(f.api.getLocalMcpState().phase, 'paired');
    } finally {await f.cleanup();}
});

test('manual retry and authorization serialize discovery; displaced retry and stale close cannot reconnect', async () => {
    const f = await fixture();
    try {
        f.api.resumeLocalMcp();f.resolveConnection(f.state.fetches[0]);await settle();
        const old = f.state.sockets[0];f.pair(old);old.remoteClose();
        const retry = [...f.state.timers.entries()].find(([, timer]) => timer.ms === 1000)?.[0];assert(retry);
        f.api.authorizeLocalDevice();assert.equal(f.state.timers.has(retry), false);
        assert.equal(f.state.fetches.length, 2);
        old.onclose({code: 1006});assert.equal(f.state.fetches.length, 2);
        f.state.fetches[1].reject(Error('hub unavailable'));await settle();
        assert.equal(f.api.getLocalMcpState().phase, 'waiting');
        const waiting = [...f.state.timers.entries()].find(([, timer]) => timer.ms === 3000)?.[0];assert(waiting);
        f.fire(waiting);assert.equal(f.state.fetches.length, 3);
        const stale = f.state.fetches[2];
        f.api.authorizeLocalDevice();assert(stale.options.signal.aborted);assert.equal(f.state.fetches.length, 4);
        f.resolveConnection(stale, 54322);await settle();assert.equal(f.state.sockets.length, 1);
        f.resolveConnection(f.state.fetches[3], 54323);await settle();
        assert.equal(f.state.sockets.length, 2);f.pair(f.state.sockets[1]);
        assert.equal(f.api.getLocalMcpState().phase, 'paired');assert.equal(f.state.timers.size, 0);
    } finally {await f.cleanup();}
});

test('disconnect and device revocation abort pending discovery without retry or late socket revival', async () => {
    const f = await fixture();
    try {
        f.api.resumeLocalMcp();const pending = f.state.fetches[0];f.api.disconnectLocalMcp();
        assert(pending.options.signal.aborted);f.resolveConnection(pending);await settle();
        assert.equal(f.api.getLocalMcpState().phase, 'idle');assert.equal(f.state.sockets.length, 0);
        f.api.resumeLocalMcp();f.resolveConnection(f.state.fetches[1]);await settle();
        const socket = f.state.sockets[0];f.pair(socket);f.requestTool(socket);await settle();
        const revoked = f.api.revokeLocalDevice();
        assert.equal(socket.readyState, 3);assert(f.state.toolCalls[0].context.signal.aborted);
        const request = f.state.fetches[2];assert(request.url.endsWith('/device/revoke'));
        request.resolve(new Response(JSON.stringify({ok: true, result: {revoked: true}}), {headers: {'Content-Type': 'application/json'}}));
        await revoked;assert.equal(f.api.getLocalMcpState().phase, 'authorization');assert.equal(f.state.timers.size, 0);
    } finally {await f.cleanup();}
});
