/*
 * 文件类型的规则：拆后缀、黑名单、能不能当文本打开、后缀合不合法。
 * fileTypes.ts 不依赖 React 和 VM，直接打包了断言。跑法（在 gandi-gui-3.0 下）：
 *
 *   node src/files/__tests__/fileTypes.mjs
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({
    entryPoints: [path.join(here, '../fileTypes.ts')], bundle: true, platform: 'node', format: 'esm',
    write: false, logLevel: 'silent'
});
const code = outputFiles[0].text;
const T = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

let n = 0;
const test = (name, fn) => {
    fn();
    n++;
    console.log(`ok   ${name}`);
};

test('拆后缀：最后一个点之后是后缀，转小写，名字原样', () => {
    assert.deepEqual(T.splitFileName('main.cpp'), {name: 'main', ext: 'cpp'});
    assert.deepEqual(T.splitFileName('Index.HTML'), {name: 'Index', ext: 'html'});
    assert.deepEqual(T.splitFileName('a.b.c'), {name: 'a.b', ext: 'c'});
    assert.deepEqual(T.splitFileName('  spaced.md  '), {name: 'spaced', ext: 'md'});
});

test('拆后缀：没有点、点在开头、点在末尾，都没有后缀', () => {
    assert.deepEqual(T.splitFileName('Makefile'), {name: 'Makefile', ext: ''});
    assert.deepEqual(T.splitFileName('.gitignore'), {name: '.gitignore', ext: ''});
    assert.deepEqual(T.splitFileName('notes.'), {name: 'notes', ext: ''});
    assert.deepEqual(T.splitFileName(''), {name: '', ext: ''});
});

test('类型：只有 js py json glsl 有自己的类型，其余一律是通用文件', () => {
    assert.equal(T.kindForExt('js'), 'JavaScript');
    assert.equal(T.kindForExt('PY'), 'Python');
    assert.equal(T.kindForExt('json'), 'Json');
    assert.equal(T.kindForExt('glsl'), 'GLSL');
    for (const ext of ['cpp', 'html', 'md', 'png', 'mp4', 'xyz', 'ts']) assert.equal(T.kindForExt(ext), 'File', ext);
});


test('文本白名单：代码和文档能打开', () => {
    for (const ext of ['js', 'py', 'json', 'glsl', 'cpp', 'h', 'html', 'css', 'md', 'txt', 'rs', 'go', 'yaml', 'xml']) {
        assert.equal(T.isTextExtension(ext), true, ext);
    }
});

test('文本白名单：图片、音视频、字体、办公文档不能打开——哪怕字节恰好是合法 UTF-8', () => {
    for (const ext of ['png', 'jpg', 'gif', 'webp', 'mp4', 'webm', 'mp3', 'wav', 'ogg', 'ttf', 'woff', 'pdf', 'docx', 'xlsx']) {
        assert.equal(T.isTextExtension(ext), false, ext);
    }
    assert.equal(T.isTextExtension('PNG'), false, '大小写不分');
});

test('后缀合法：服务端只收 1 到 8 个字母数字', () => {
    for (const ext of ['a', 'cpp', 'json', 'webm', 'abcd1234']) assert.equal(T.validExtension(ext), true, ext);
    for (const ext of ['', 'abcd12345', 'c++', 'a-b', 'a b', 'é', 'tar.gz']) assert.equal(T.validExtension(ext), false, ext);
});

test('没有后缀的文件存成 txt，而 txt 是合法后缀也是文本', () => {
    assert.equal(T.NO_EXTENSION, 'txt');
    assert.equal(T.validExtension(T.NO_EXTENSION), true);
    assert.equal(T.isTextExtension(T.NO_EXTENSION), true);
});

test('大小：5 MB 提示、50 MB 上限、累计超限的及之后拒绝', () => {
    const MB = 1024 * 1024;
    assert.equal(T.WARN_FILE_BYTES, 5 * MB);
    assert.equal(T.MAX_FILE_BYTES, 50 * MB);
    const p = T.planBySize([{size: 1}, {size: 6 * MB}, {size: 51 * MB}, {size: 30 * MB}, {size: 20 * MB}, {size: 1}]);
    assert.deepEqual(p.small.map(f => f.size), [1]);
    assert.deepEqual(p.big.map(f => f.size), [6 * MB, 30 * MB]);
    assert.deepEqual(p.rejected.map(f => f.size), [51 * MB, 20 * MB, 1]);
});

console.log(`\n${n}/${n} passed`);
