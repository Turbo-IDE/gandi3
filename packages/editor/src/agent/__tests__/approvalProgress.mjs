// Actual localMcp + operation + confirmation queue; memory sockets only, no services.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {EventEmitter} from 'node:events';
import {JSDOM} from 'jsdom';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const vm = new EventEmitter();
const nodes = [];
const sockets = [];
const fixture = globalThis.__approvalFixture = {vm, nodes, run: null};
class Socket {
    static OPEN = 1;
    constructor() { this.readyState = 1; this.sent = []; sockets.push(this); }
    send(text) { this.sent.push(JSON.parse(text)); }
    close() { this.readyState = 3; this.onclose?.({code: 1000}); }
    receive(message) { this.onmessage({data: JSON.stringify(message)}); }
}
globalThis.WebSocket = Socket;
globalThis.document = new JSDOM('<body></body>').window.document;
globalThis.window = {setTimeout: () => 1, clearTimeout() {}};
globalThis.localStorage = {setItem() {}, getItem() {return null;}, removeItem() {}};
const bundled = await build({stdin: {contents: `export * from './src/agent/localMcp'; export * from './src/agent/operation';
    export * from './src/agent/approvalStatus'; export * from './src/ui/ask';`, resolveDir: root},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', jsx: 'automatic',
    plugins: [{name: 'fixture', setup(b) {
        b.onResolve({filter: /^(?:@\/vm\/engine|@\/i18n|@\/ui\/toast|\.\/tools|\.\/virtualFiles|react-dom\/client|react(?:\/jsx-runtime)?|\.\/ConfirmDialog)$/}, a => ({path: a.path, namespace: 'stub'}));
        b.onLoad({filter: /.*/, namespace: 'stub'}, a => ({contents:
            a.path === '@/vm/engine' ? 'export const engine={vm:globalThis.__approvalFixture.vm};' :
            a.path === '@/i18n' ? 'export const t=x=>x; export const tm=x=>x;' :
            a.path === '@/ui/toast' ? 'export const toast={success(){},warn(){},error(){}};' :
            a.path === './tools' ? 'export const callTool=(...args)=>globalThis.__approvalFixture.run(...args);' :
            a.path === './virtualFiles' ? 'export class FileError extends Error {constructor(code,message,path,details){super(message);Object.assign(this,{code,path,details});}}' :
            a.path === 'react' ? 'export const useSyncExternalStore=()=>{};' :
            a.path === 'react/jsx-runtime' ? 'export const jsx=(type,props)=>({type,props}); export const jsxs=jsx;' :
            a.path === 'react-dom/client' ? 'export const createRoot=()=>({render:node=>globalThis.__approvalFixture.nodes.push(node)});' :
            'export default function ConfirmDialog(){}'}));
    }}]});
const api = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].contents).toString('base64'));
const turn = () => new Promise(resolve => setImmediate(resolve));
const pair = () => {
    api.pairLocalMcp('e'.repeat(48));
    const socket = sockets.at(-1);
    socket.onopen();
    const generation = api.projectOperationState().generation;
    socket.receive({type: 'paired', generation, session: 'bound'});
    return {socket, generation};
};
const request = (f, id) => f.socket.receive({type: 'request', id, method: 'add_extension', args: {extensionId: 'pen', approved: true},
    generation: f.generation, session: 'bound'});
let committed = 0;
fixture.run = async (_method, _args, context) => {
    const allowed = await api.ask({title: 'approve', signal: context.signal});
    context.check();
    if (!allowed) throw Object.assign(new Error('rejected'), {code: 'E_APPROVAL'});
    committed++;
    return {loaded: true};
};
{
    const f = pair();
    request(f, 1);
    assert.deepEqual(f.socket.sent.filter(frame => frame.type === 'progress').map(frame => frame.status), ['running', 'waiting-approval']);
    // A client-supplied approved flag above did not settle the real UI ask.
    assert.equal(committed, 0);
    nodes.at(-1).props.onOk();
    await turn();
    assert.equal(committed, 1);
    assert.deepEqual(f.socket.sent.filter(frame => frame.type === 'progress').map(frame => frame.status), ['running', 'waiting-approval', 'running']);
    assert.equal(f.socket.sent.find(frame => frame.type === 'response').result.loaded, true);
    assert.equal(JSON.stringify(f.socket.sent.filter(frame => frame.type === 'progress')).includes('bound'), false);
    api.disconnectLocalMcp();
}
{
    const f = pair();
    request(f, 2);
    nodes.at(-1).props.onCancel();
    await turn();
    assert.equal(f.socket.sent.find(frame => frame.type === 'response').error.code, 'E_APPROVAL');
    assert.equal(committed, 1);
    api.disconnectLocalMcp();
}
for (const mode of ['cancel', 'reset', 'disconnect']) {
    const f = pair();
    request(f, 3);
    const staleDialog = nodes.at(-1);
    if (mode === 'cancel') f.socket.receive({type: 'cancel', id: 3});
    if (mode === 'reset') vm.emit('PROJECT_LOADING');
    if (mode === 'disconnect') api.disconnectLocalMcp();
    await turn();
    staleDialog.props.onOk(); // late click must not authorize a cancelled request
    await turn();
    assert.equal(committed, 1, mode);
    assert.equal(nodes.at(-1), null, mode);
    assert.equal(f.socket.sent.filter(frame => frame.type === 'progress').at(-1).status, 'waiting-approval');
    if (mode === 'cancel') assert.equal(f.socket.sent.find(frame => frame.type === 'response').error.code, 'E_CANCELLED');
    if (mode === 'reset') { vm.emit('PROJECT_LOADED'); api.disconnectLocalMcp(); }
}
// Queued and concurrent asks for one operation stay waiting until the last ask settles.
{
    const op = api.createOperation();
    const phases = [];
    const stop = api.observeApproval(op.signal, phase => phases.push(phase));
    const first = api.ask({title: 'one', signal: op.signal});
    const second = api.ask({title: 'two', signal: op.signal});
    assert.deepEqual(phases, ['waiting-approval']);
    nodes.at(-1).props.onOk(); await first;
    assert.deepEqual(phases, ['waiting-approval']);
    nodes.at(-1).props.onCancel(); await second;
    assert.deepEqual(phases, ['waiting-approval', 'running']);
    stop(); op.dispose();
}
fixture.run = async () => ({content: '中'.repeat(5 * 1024 * 1024)});
{
    const f = pair(); request(f, 90); await turn();
    const response = f.socket.sent.find(frame => frame.type === 'response');
    assert.equal(response.error.code, 'E_RESPONSE_SIZE');
    assert.equal(response.error.details.outcome, 'unknown');
    assert.equal(response.result, undefined);
}
console.log('Approval progress: trusted UI phases, acceptance/rejection, cancellation, reset, disconnect, queued waits and full response UTF8 envelope cap passed');
