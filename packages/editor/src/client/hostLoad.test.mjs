import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

// tm 只是给提取脚本看的标记（原样返回），测试里不需要把整套 i18n 打进来。
const {outputFiles} = await build({
    entryPoints: [fileURLToPath(new URL('./hostLoad.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent',
    plugins: [{name: 'tm-stub', setup: bundler => bundler.onResolve({filter: /^@\/i18n\/core$/}, () => ({path: 'tm-stub', namespace: 'tm-stub'}))},
        {name: 'tm-stub-load', setup: bundler => bundler.onLoad({filter: /.*/, namespace: 'tm-stub'}, () => ({contents: 'export const tm = text => text;', loader: 'js'}))}]
});
const {createHostLoadStore: createInSandbox} = (() => {
    const context = {module: {exports: {}}, window: {}};
    vm.runInNewContext(outputFiles[0].text, context);
    return context.module.exports;
})();
// 沙箱里造出来的对象原型是另一个上下文的，deepEqual 会把「值一样」判成不等；读出来时统一转成本上下文的普通对象。
const plain = value => JSON.parse(JSON.stringify(value));
const createHostLoadStore = (...args) => {
    const store = createInSandbox(...args);
    return {...store, get: () => plain(store.get())};
};

const hostOf = ({expectsProject, withState = true} = {}) => {
    let push;
    let offCalls = 0;
    const host = {
        ...(expectsProject === undefined ? {} : {expectsProject}),
        onProjectReceived: () => () => undefined,
        ...(withState ? {onProjectLoadState: handler => { push = handler; return () => { offCalls += 1; push = undefined; }; }} : {})
    };
    return {host, push: state => push(state), get offCalls() { return offCalls; }, get attached() { return Boolean(push); }};
};

test('no host, or a host that expects no project, goes straight into the editor', () => {
    assert.deepEqual(createHostLoadStore(zh => zh, null).get(), {phase: 'idle'});
    assert.deepEqual(createHostLoadStore(zh => zh, {}).get(), {phase: 'idle'});
    // 新建空作品：宿主明确说没有作品要来
    assert.deepEqual(createHostLoadStore(zh => zh, hostOf({expectsProject: false}).host).get(), {phase: 'idle'});
    // 宿主没声明：和以前完全一样
    assert.deepEqual(createHostLoadStore(zh => zh, hostOf().host).get(), {phase: 'idle'});
});

test('the host is read lazily: App creates the store at module load, the host only exists after the handshake', () => {
    // 真实顺序：App.tsx 模块顶层先建 store → installHost() 握手完成、window.GandiEditorHost 装上 → 才挂载渲染。
    // 之前在建 store 时就读宿主，读到的永远是「没有宿主」，加载界面从来不出现。
    let installed = null;
    const store = createHostLoadStore(zh => zh, () => installed);
    // 宿主还没装上时读：保持空闲，但不能把这个结果固定下来
    assert.deepEqual(store.get(), {phase: 'idle'});
    installed = hostOf({expectsProject: true}).host;
    // 握手完成之后第一次渲染读到：这次要看到「下载作品中」
    assert.deepEqual(store.get(), {phase: 'waiting', title: '正在下载作品…'});
    // 固定下来之后，宿主对象怎么变都不再重读
    installed = null;
    assert.deepEqual(store.get(), {phase: 'waiting', title: '正在下载作品…'});
});

test('lazy host: done() and fail() before the host is known do nothing, and attach waits for it', () => {
    let installed = null;
    const store = createHostLoadStore(zh => zh, () => installed);
    store.fail('too early');
    store.done();
    assert.deepEqual(store.get(), {phase: 'idle'});
    const off = store.attach();
    assert.equal(typeof off, 'function');
    off();
    const harness = hostOf({expectsProject: true});
    installed = harness.host;
    const second = store.attach();
    harness.push({state: 'failed', message: '没有读到作品文件'});
    assert.deepEqual(store.get(), {phase: 'failed', message: '没有读到作品文件'});
    second();
});

test('a host that expects a project shows the title from the very first read, with no data yet', () => {
    const store = createHostLoadStore(zh => zh, hostOf({expectsProject: true}).host);
    assert.deepEqual(store.get(), {phase: 'waiting', title: '正在下载作品…'});
});

test('the title goes through the editor translation', () => {
    const store = createHostLoadStore(zh => `T(${zh})`, hostOf({expectsProject: true}).host);
    assert.equal(store.get().title, 'T(正在下载作品…)');
});

test('expecting a project without any way to receive one does not trap the editor behind a loader', () => {
    const store = createHostLoadStore(zh => zh, {expectsProject: true});
    assert.deepEqual(store.get(), {phase: 'idle'});
});

test('done() hands the screen over and notifies subscribers once', () => {
    const store = createHostLoadStore(zh => zh, hostOf({expectsProject: true}).host);
    let notified = 0;
    store.subscribe(() => { notified += 1; });
    store.done();
    assert.deepEqual(store.get(), {phase: 'idle'});
    assert.equal(notified, 1);
    store.done();
    assert.equal(notified, 1, 'idle -> idle is not a change');
});

test('a failure from the host shows its reason and is not covered by a later preparing', () => {
    const harness = hostOf({expectsProject: true});
    const store = createHostLoadStore(zh => zh, harness.host);
    const off = store.attach();
    harness.push({state: 'failed', message: 'Invalid encrypted project (decryption failed)'});
    assert.deepEqual(store.get(), {phase: 'failed', message: 'Invalid encrypted project (decryption failed)'});
    harness.push({state: 'preparing'});
    assert.equal(store.get().phase, 'failed', 'the reason must stay readable');
    off();
    assert.equal(harness.offCalls, 1);
});

test('preparing can refine the title; a blank one falls back to the default', () => {
    const harness = hostOf({expectsProject: true});
    const store = createHostLoadStore(zh => zh, harness.host);
    store.attach();
    harness.push({state: 'preparing', title: '正在解密作品'});
    assert.deepEqual(store.get(), {phase: 'waiting', title: '正在解密作品'});
    harness.push({state: 'preparing', title: '   '.trim()});
    assert.deepEqual(store.get(), {phase: 'waiting', title: '正在下载作品…'});
});

test('host text is bounded, and malformed states are ignored', () => {
    const harness = hostOf({expectsProject: true});
    const store = createHostLoadStore(zh => zh, harness.host);
    store.attach();
    harness.push({state: 'failed', message: 'x'.repeat(5000)});
    assert.equal(store.get().message.length, 400);
    const other = hostOf({expectsProject: true});
    const second = createHostLoadStore(zh => zh, other.host);
    second.attach();
    for (const junk of [null, undefined, {}, {state: 'weird'}, 'failed', 7]) other.push(junk);
    assert.deepEqual(second.get(), {phase: 'waiting', title: '正在下载作品…'});
    other.push({state: 'failed', message: ''});
    assert.deepEqual(second.get(), {phase: 'failed', message: '作品载入失败'});
});

test('an editor-side load failure fills the loader only while the host is delivering a project', () => {
    const waiting = createHostLoadStore(zh => zh, hostOf({expectsProject: true}).host);
    waiting.fail('作品载入失败：坏了');
    assert.deepEqual(waiting.get(), {phase: 'failed', message: '作品载入失败：坏了'});
    // 网页版 / 新建作品：用户自己打开文件失败，仍是原来的状态栏提示，不能把整个编辑器盖住
    const web = createHostLoadStore(zh => zh, null);
    web.fail('boom');
    assert.deepEqual(web.get(), {phase: 'idle'});
    // 作品已经装好之后再有失败（比如之后手动打开别的文件）也不能占满界面
    const done = createHostLoadStore(zh => zh, hostOf({expectsProject: true}).host);
    done.done();
    done.fail('later');
    assert.deepEqual(done.get(), {phase: 'idle'});
});

test('attach is a no-op without a state channel', () => {
    const store = createHostLoadStore(zh => zh, hostOf({expectsProject: true, withState: false}).host);
    const off = store.attach();
    assert.equal(typeof off, 'function');
    off();
});

test('App covers the editor from the first frame and hands over after the project is applied', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    // 整页只有一份，换语言重挂不重置
    assert.match(app, /const hostLoad = createHostLoadStore\(i18nT\);/);
    // 创建发生在模块顶层，那时宿主还没握手完；store 必须在第一次读取时才去找宿主（默认参数就是 clientBridge 这个函数）
    const store = readFileSync(new URL('./hostLoad.ts', import.meta.url), 'utf8');
    assert.match(store, /hostSource: Host \| \(\(\) => Host\) = clientBridge/);
    assert.doesNotMatch(store, /host: ReturnType<typeof clientBridge> = clientBridge\(\)/);
    assert.match(app, /useSyncExternalStore\(hostLoad\.subscribe, hostLoad\.get\)/);
    assert.match(app, /useEffect\(\(\) => hostLoad\.attach\(\), \[\]\)/);
    const jsx = app.slice(app.indexOf("{hostPhase.phase === 'failed' ? ("), app.indexOf(') : joining ? ('));
    // 优先级：失败 > 编辑器自己的「正在打开作品」> 等宿主 > 协作加入
    const order = [jsx.indexOf("hostPhase.phase === 'failed'"), jsx.indexOf(': loading ?'),
        jsx.indexOf("hostPhase.phase === 'waiting'")];
    assert.ok(order.every(position => position >= 0) && order[0] < order[1] && order[1] < order[2], String(order));
    assert.match(jsx, /<Loader title=\{i18nT\('作品载入失败'\)\} message=\{hostPhase\.message\} error \/>/);
    assert.match(jsx, /<Loader title=\{hostPhase\.title\} quiet \/>/);
    // 装好交棒；失败留在加载界面，并且仍把错误抛回宿主
    const load = app.slice(app.indexOf('    const load = '), app.indexOf('    useEffect(() => {\n        const bump'));
    assert.match(load, /\.then\(\(\) => \{[\s\S]*hostLoad\.done\(\);[\s\S]*\}\)/);
    assert.match(load, /hostLoad\.fail\(i18nT\('作品载入失败：\{message\}'[\s\S]*throw err;/);
});

test('Loader error mode: alert role, no bar, danger styling; quiet mode drops the progress line', () => {
    const loader = readFileSync(new URL('../ui/Loader.tsx', import.meta.url), 'utf8');
    assert.match(loader, /role=\{error \? 'alert' : 'status'\}/);
    assert.match(loader, /!error && progress && progress\.total > 0/);
    assert.match(loader, /quiet && !error && message === undefined \? null/);
    const css = readFileSync(new URL('../ui/loader.css', import.meta.url), 'utf8');
    assert.match(css, /\.loader\.is-error \.loader-message \{[^}]*var\(--g-danger\)/);
    assert.match(css, /\.loader\.is-error \.loader-top,[\s\S]*animation: none/);
});

test('the host contract stays optional and generic', () => {
    const mode = readFileSync(new URL('./mode.ts', import.meta.url), 'utf8');
    assert.match(mode, /expectsProject\?: boolean;/);
    assert.match(mode, /onProjectLoadState\?: \(handler: \(state: HostProjectLoadState\) => void\) => \(\) => void;/);
    assert.match(mode, /\| \{state: 'preparing'; title\?: string\}/);
    assert.match(mode, /\| \{state: 'failed'; message: string\};/);
    for (const forbidden of [/ccw/i, /community/i, /oss/i, /student/i, /electron/i]) {
        const block = mode.slice(mode.indexOf('宿主要交一份作品过来时'), mode.indexOf('onProjectLoadState?:'));
        assert.doesNotMatch(block, forbidden);
    }
});
